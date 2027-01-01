/**
 * What each copy takes, and which keys remove a highlight, once. Where a cut leaves the caret is
 * `e2e/copy-blocks.spec.ts`'s.
 */

import { invoke } from '@tauri-apps/api/core'
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { blocksAsText, copyBlocksAs } from '@/components/block-tree/copy-blocks'
import { copyHighlight, highlightedBlocks } from '@/components/block-tree/highlight-copy'
import { removeHighlight } from '@/components/block-tree/highlight-remove'
import { useBlockCopy } from '@/components/block-tree/use-block-copy'
import { ownCopy } from '@/editor/pasted-input'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import type { CopiedForms } from '@/lib/clipboard'
import { copyInFlight } from '@/lib/copy-in-flight'
import { isMac } from '@/lib/platform'
import { invalidatePropertyKeysCache } from '@/lib/property-keys-cache'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

type PageStore = ReturnType<typeof createPageBlockStore>
const mounted = vi.hoisted(() => [] as PageStore[])
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  forEachPageStore: (fn: (pageId: string, store: PageStore) => void) =>
    mounted.forEach((store, i) => fn(`DAY_${i}`, store)),
}))
const writeCopy = vi.hoisted(() => vi.fn())
vi.mock('@/lib/clipboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/clipboard')>()
  writeCopy.mockImplementation((copy: CopiedForms) => Promise.resolve(actual.rememberCopy(copy)))
  return { ...actual, writeCopy, writeText: vi.fn() }
})

vi.mock('@/components/block-tree/highlight-copy', () => ({
  copyHighlight: vi.fn(() => Promise.resolve()),
  highlightedBlocks: vi.fn(() => []),
  highlightedParts: (blocks: unknown[]) => blocks,
  highlightedWords: () => '',
}))
vi.mock('@/components/block-tree/highlight-remove', () => ({
  blocksLeft: vi.fn(() => Promise.resolve(new Set(['A']))),
  removeHighlight: vi.fn(),
}))
const notifyError = vi.hoisted(() => vi.fn())
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  isMac: vi.fn(() => false),
}))
vi.mock('@/lib/notify', () => ({ notify: Object.assign(vi.fn(), { error: notifyError }) }))

const asked: unknown[] = []

function dayOf(pageId: string, ...ids: string[]): PageStore {
  const store = createPageBlockStore(pageId)
  store.setState({ blocks: ids.map((id) => makeBlock({ id, depth: 0 })) })
  mounted.push(store)
  return store
}

function setup(pageStore: PageStore, focusedBlockId: string | null = null, isEmpty = false) {
  const tiptap = {
    isEmpty,
    schema: {},
    commands: { setTextSelection: vi.fn() },
    view: { focus: vi.fn(), state: { selection: { empty: true } } },
  }
  const editor = { editor: tiptap, unmount: vi.fn(), mount: vi.fn() }
  const editorLoaded = vi.fn(() => Promise.resolve())
  const clearSelected = vi.fn()
  const setFocused = vi.fn((id: string | null) => useBlockStore.setState({ focusedBlockId: id }))
  useBlockStore.setState({ focusedBlockId })
  const { result } = renderHook(() =>
    useBlockCopy({
      pageStore,
      visibleIds: pageStore.getState().blocks.map((b) => b.id) as unknown as MountedIds,
      rovingEditorRef: { current: editor as unknown as RovingEditorHandle },
      editorLoaded,
      setFocused,
      clearSelected,
    }),
  )
  return { ...result.current, clearSelected, editor, editorLoaded, setFocused }
}

beforeEach(() => {
  mounted.length = 0
  asked.length = 0
  writeCopy.mockClear()
  useBlockStore.setState({ selectedBlockIds: [] })
  stubInvoke(vi.mocked(invoke), {
    get_blocks_source: (args) => {
      asked.push(args['blockIds'])
      return (args['blockIds'] as string[]).map((id) => `- ${id}\n`).join('')
    },
  })
})

describe('useBlockCopy', () => {
  it('a selected block goes with the whole selection, over the days it spans', async () => {
    const day1 = dayOf('DAY_0', 'A', 'B')
    dayOf('DAY_1', 'C')
    useBlockStore.setState({ selectedBlockIds: ['A', 'C'] })

    expect(await setup(day1).copy(['A'], false)).toBe(true)

    expect(asked).toEqual([['A'], ['C']])
  })

  it('a block that is not selected goes alone', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    useBlockStore.setState({ selectedBlockIds: ['A'] })
    await setup(day).copy(['B'], false)
    expect(asked).toEqual([['B']])
    expect(writeCopy.mock.calls[0]?.[0].documentText).toBe('- B\n')
  })

  it('a property named beyond a to z stays out of what other programs read, as any other', async () => {
    const documentText = '- table\n  Größe:: 5\n  height:: 6\n'
    stubInvoke(vi.mocked(invoke), {
      get_blocks_source: () => documentText,
      list_property_keys: () => ['Größe', 'height'],
    })
    useSpaceStore.setState({ currentSpaceId: 'S' })
    onTestFinished(() => {
      useSpaceStore.setState({ currentSpaceId: null })
      invalidatePropertyKeysCache()
    })

    await setup(dayOf('DAY_0', 'A')).copy(['A'], false)

    const forms = writeCopy.mock.calls[0]?.[0] as CopiedForms
    expect(forms).toMatchObject({ documentText, text: '- table\n' })
    expect(forms.html).toContain('<li>table</li>')
    expect(await blocksAsText([['A']], 'markdown')).toBe('- table\n')
  })

  it('with nothing to copy it leaves the clipboard, and a cut leaves the block', async () => {
    const day = dayOf('DAY_0', 'A')
    stubInvoke(vi.mocked(invoke), { get_blocks_source: () => '\n' })
    const { copy, clearSelected } = setup(day)
    expect(await copy(['A'], false)).toBe(false)
    expect(await copy(['A'], true)).toBe(false)
    expect(writeCopy).not.toHaveBeenCalled()
    expect(clearSelected).not.toHaveBeenCalled()
    expect(day.getState().blocks).toHaveLength(1)
  })

  it.each([
    ['a copy', (copy: (ids: string[], isCut: boolean) => Promise<unknown>) => copy(['A'], false)],
    ['a copy as Markdown', () => copyBlocksAs([['A']], 'markdown')],
  ])('%s that reads as the cut before it moves nothing', async (_what, copyAgain) => {
    const day = dayOf('DAY_0', 'A', 'B')
    day.setState({ removeMany: vi.fn().mockResolvedValue({ failed: [] }) })
    const { copy } = setup(day)
    const pasted = () => ownCopy('', '- A\n')
    await copy(['A'], true)
    // The cut is still in the system's clipboard history after another copy.
    await copy(['B'], false)
    expect(pasted()).toMatchObject({ kind: 'blocks', cut: ['A'] })
    await copyAgain(copy)
    expect(pasted()).toMatchObject({ kind: 'blocks', cut: [] })
  })

  it('a cut of selected blocks selects the one above, or else the one below', async () => {
    const day = dayOf('DAY_0', 'A', 'B', 'C')
    const next = dayOf('DAY_1', 'D')
    for (const store of [day, next])
      store.setState({ removeMany: vi.fn().mockResolvedValue({ failed: [] }) })
    const rows = document.createElement('ul')
    rows.innerHTML = ['A', 'B', 'C', 'D'].map((id) => `<li data-block-id="${id}"></li>`).join('')
    document.body.append(rows)
    onTestFinished(() => rows.remove())
    const { copy } = setup(day)
    const afterCut = async (...ids: string[]) => {
      useBlockStore.setState({ selectedBlockIds: ids })
      await copy(ids, true)
      return useBlockStore.getState().selectedBlockIds
    }
    expect(await afterCut('B', 'C')).toEqual(['A'])
    expect(await afterCut('A', 'B')).toEqual(['C'])
    // Over two days it is the block above the first of all.
    expect(await afterCut('D', 'C')).toEqual(['B'])
    expect(await afterCut('A', 'B', 'C', 'D')).toEqual(['A', 'B', 'C', 'D'])
    // With none left in its days it selects nothing: `clearSelected` is a spy here.
    expect(await afterCut('A', 'B', 'C')).toEqual(['A', 'B', 'C'])

    // Not where the user went on to edit, nor for a block that was not selected.
    useBlockStore.setState({ selectedBlockIds: ['B'], focusedBlockId: null })
    const cut = copy(['B'], true)
    useBlockStore.setState({ selectedBlockIds: [], focusedBlockId: 'C' })
    await cut
    expect(useBlockStore.getState()).toMatchObject({ selectedBlockIds: [], focusedBlockId: 'C' })
    useBlockStore.setState({ focusedBlockId: null })
    await copy(['B'], true)
    expect(useBlockStore.getState().selectedBlockIds).toEqual([])
  })

  it('at the caret it takes the key, but not on a blank block', async () => {
    const day = dayOf('DAY_0', 'A')
    expect(setup(day, 'A', true).copyAtCaret(false)).toBe(false)
    expect(setup(day, null).copyAtCaret(false)).toBe(false)
    expect(setup(day, 'A').copyAtCaret(false)).toBe(true)
    await vi.waitFor(() => expect(writeCopy).toHaveBeenCalledTimes(1))
  })
})

describe('the keys on a highlight', () => {
  const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  const highlight = (store: PageStore) => {
    getSelection()?.selectAllChildren(document.body)
    vi.mocked(highlightedBlocks).mockReturnValue(
      store.getState().blocks.map((block) => ({ block })) as unknown as ReturnType<
        typeof highlightedBlocks
      >,
    )
  }

  beforeEach(() => {
    vi.mocked(highlightedBlocks).mockReturnValue([])
    vi.mocked(copyHighlight).mockClear().mockResolvedValue()
    vi.mocked(removeHighlight).mockClear().mockResolvedValue(true)
    notifyError.mockClear()
  })

  it('Delete and Backspace remove it, from the tree of its first block, outside a field', () => {
    const day = dayOf('DAY_0', 'A', 'B')
    setup(day)
    setup(dayOf('DAY_1', 'C'))
    expect(press('Delete')).toBe(false)
    highlight(day)
    for (const tag of ['input', 'button']) {
      const control = document.createElement(tag)
      document.body.append(control)
      expect(press('Delete', {}, control)).toBe(false)
      control.remove()
    }
    expect(removeHighlight).not.toHaveBeenCalled()

    expect(press('Delete')).toBe(true)
    expect(press('Backspace')).toBe(true)
    expect(removeHighlight).toHaveBeenCalledTimes(2)
    expect(copyHighlight).not.toHaveBeenCalled()
  })

  it('a letter replaces it and is no shortcut of the app, in a field it is typed there', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    setup(day)
    expect(press('a')).toBe(false)
    highlight(day)
    for (const tag of ['input', 'button']) {
      const control = document.createElement(tag)
      document.body.append(control)
      expect(press('a', {}, control)).toBe(false)
      control.remove()
    }
    const shortcut = vi.fn()
    document.addEventListener('keydown', shortcut)
    // oxlint-disable-next-line typescript/no-deprecated -- the code under test reads keyCode 229, WebKit's only mark
    const composed = { keyCode: 229 } as KeyboardEventInit
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { isComposing: true }, composed])
      expect(press('a', init)).toBe(false)
    for (const key of ['Shift', 'Dead', 'Process', 'F5', 'ArrowDown', 'Tab'])
      expect(press(key)).toBe(false)
    expect(removeHighlight).not.toHaveBeenCalled()
    shortcut.mockClear()
    expect(press('?')).toBe(true)
    expect(shortcut).not.toHaveBeenCalled()
    document.removeEventListener('keydown', shortcut)
    expect(vi.mocked(removeHighlight).mock.calls.map((call) => call[3])).toEqual(['?'])
    await Promise.resolve()
  })

  it('AltGr and macOS’s Option type a character, but not where that is a shortcut', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    setup(day)
    highlight(day)
    const chord = async (init: KeyboardEventInit, altGraph = false) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      // jsdom has it for any Alt.
      event.getModifierState = (key) => key === 'AltGraph' && altGraph
      document.body.dispatchEvent(event)
      await Promise.resolve()
      await Promise.resolve()
    }
    const today = { key: '†', code: 'KeyT', altKey: true }
    const accented = { key: 'ł', code: 'KeyL', altKey: true }
    await chord({ key: '€', ctrlKey: true, altKey: true }, true)
    await chord(accented)
    vi.mocked(isMac).mockReturnValue(true)
    await chord(today)
    await chord(accented)
    vi.mocked(isMac).mockReturnValue(false)
    expect(vi.mocked(removeHighlight).mock.calls.map((call) => call[3])).toEqual(['€', 'ł'])
  })

  it('leaves the keys to the ticked blocks', () => {
    const day = dayOf('DAY_0', 'A', 'B')
    setup(day)
    highlight(day)
    useBlockStore.setState({ selectedBlockIds: ['A'] })
    expect(press('Delete')).toBe(false)
    expect(removeHighlight).not.toHaveBeenCalled()
    useBlockStore.setState({ selectedBlockIds: [] })
    expect(press('Delete')).toBe(true)
    expect(removeHighlight).toHaveBeenCalledOnce()
  })

  it('Escape drops it, and removes nothing', () => {
    const day = dayOf('DAY_0', 'A', 'B')
    setup(day)
    highlight(day)
    const drop = vi.spyOn(getSelection() as Selection, 'removeAllRanges')
    press('Delete')
    expect(drop).not.toHaveBeenCalled()
    expect(press('Escape')).toBe(true)
    expect(drop).toHaveBeenCalledTimes(1)
    expect(removeHighlight).toHaveBeenCalledTimes(1)
    drop.mockRestore()
  })

  it.each([
    ['Delete', {}, 0, undefined],
    ['x', { ctrlKey: true }, 1, undefined],
    ['a', {}, 0, 'a'],
  ])('%s before the editor has loaded removes it once it has', async (key, held, copies, typed) => {
    const day = dayOf('DAY_0', 'A', 'B')
    const { editor, editorLoaded } = setup(day)
    highlight(day)
    const { editor: tiptap } = editor
    let loaded: () => void = () => {}
    editorLoaded.mockReturnValue(
      new Promise((resolve) => {
        loaded = resolve
      }),
    )
    Object.assign(editor, { editor: null })
    expect(press(key, held)).toBe(true)
    // What is highlighted next would be removed from the text as it was before.
    expect(press('Delete')).toBe(true)
    expect(removeHighlight).not.toHaveBeenCalled()

    Object.assign(editor, { editor: tiptap })
    loaded()
    await vi.waitFor(() => expect(copyInFlight()).toBeNull())
    expect(vi.mocked(removeHighlight).mock.calls.map((call) => call[3])).toEqual([typed])
    expect(copyHighlight).toHaveBeenCalledTimes(copies)
  })

  it('before the editor has loaded a day that is only touched does not answer', async () => {
    const days = [dayOf('DAY_0', 'A'), dayOf('DAY_1', 'B')]
    const loads = days.map((day) => {
      const { editor, editorLoaded } = setup(day)
      Object.assign(editor, { editor: null })
      return editorLoaded
    })
    getSelection()?.selectAllChildren(document.body)
    vi.mocked(highlightedBlocks).mockReturnValue(
      days.map((day, i) => ({
        block: day.getState().blocks[0],
        touched: i === 0,
      })) as unknown as ReturnType<typeof highlightedBlocks>,
    )
    expect(press('Delete')).toBe(true)
    expect(loads.map((load) => load.mock.calls.length)).toEqual([0, 1])
    await vi.waitFor(() => expect(copyInFlight()).toBeNull())
  })

  it('a paste before the editor has loaded holds others back only until it has', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    const { editor, pasteOver } = setup(day)
    highlight(day)
    const { editor: tiptap } = editor
    Object.assign(editor, { editor: null })
    // The paste that lands sends an event of its own, which would wait for itself.
    const held: unknown[] = []
    vi.mocked(removeHighlight).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve))
      held.push(copyInFlight())
      return true
    })
    const pasted = pasteOver(document.body)?.(new DataTransfer())
    expect(copyInFlight()).not.toBeNull()
    Object.assign(editor, { editor: tiptap })
    await pasted
    expect(held).toEqual([null])
  })

  it('a page left before the editor has loaded gives the letters back to the app', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    const { editor } = setup(day)
    highlight(day)
    Object.assign(editor, { editor: null })
    expect(press('a')).toBe(true)
    await vi.waitFor(() => expect(copyInFlight()).toBeNull())
    vi.mocked(highlightedBlocks).mockReturnValue([])
    expect(press('b')).toBe(false)
    expect(removeHighlight).not.toHaveBeenCalled()
  })

  it('Ctrl+C before the editor has loaded leaves the words there if the page is left', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    const { editor, editorLoaded } = setup(day)
    highlight(day)
    Object.assign(editor, { editor: null })
    const words = vi.spyOn(getSelection() as Selection, 'toString').mockReturnValue('two words')
    const setData = vi.fn()
    const copy = Object.assign(new Event('copy', { cancelable: true }), {
      clipboardData: { setData },
    })
    document.dispatchEvent(copy)
    expect(copy.defaultPrevented).toBe(true)
    expect(setData.mock.calls).toEqual([['text/plain', 'two words']])
    expect(editorLoaded).toHaveBeenCalledTimes(1)
    expect(copyHighlight).not.toHaveBeenCalled()
    words.mockRestore()
  })

  it('Ctrl+X removes it once, after the copy, though a key is pressed meanwhile', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    setup(day)
    highlight(day)
    let copied: () => void = () => {}
    vi.mocked(copyHighlight).mockReturnValue(
      new Promise((resolve) => {
        copied = resolve
      }),
    )
    expect(press('x', { ctrlKey: true })).toBe(true)
    expect(press('x', { ctrlKey: true })).toBe(true)
    expect(press('Delete')).toBe(true)
    await Promise.resolve()
    expect(removeHighlight).not.toHaveBeenCalled()
    copied()
    await vi.waitFor(() => expect(copyInFlight()).toBeNull())
    expect(removeHighlight).toHaveBeenCalledTimes(1)
    expect(copyHighlight).toHaveBeenCalledTimes(1)
    // The files of a block that stays are not copied.
    expect(vi.mocked(copyHighlight).mock.calls[0]?.[2]).toEqual(new Set(['A']))
  })

  it('Ctrl+X removes nothing when the copy fails, and tells', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    setup(day)
    highlight(day)
    vi.mocked(copyHighlight).mockRejectedValue(new Error('refused'))
    press('x', { ctrlKey: true })
    await vi.waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1))
    expect(removeHighlight).not.toHaveBeenCalled()
  })

  it('puts the caret at the join, or at the end of the block before, or in the one after', async () => {
    const day = dayOf('DAY_0', 'A', 'B', 'C')
    const { editor, setFocused } = setup(day)
    highlight(day)
    const putCaretOn = async (at: Parameters<Parameters<typeof removeHighlight>[2]>[0]) => {
      vi.mocked(removeHighlight).mockImplementation((_blocks, _schema, putCaret) => {
        putCaret(at)
        return Promise.resolve(true)
      })
      editor.editor.view.focus.mockClear()
      press('Delete')
      await Promise.resolve()
      expect(editor.editor.view.focus).toHaveBeenCalledTimes(1)
    }
    await putCaretOn({ id: 'A', content: 'one two', pos: 5 })
    expect(editor.mount).toHaveBeenLastCalledWith('A', 'one two')
    expect(editor.editor.commands.setTextSelection).toHaveBeenLastCalledWith(5)
    expect(setFocused).toHaveBeenLastCalledWith('A')

    await putCaretOn(new Set(['B']))
    expect(editor.mount).toHaveBeenLastCalledWith('A', 'Test block', { cursorPlacement: 'end' })
    await putCaretOn(new Set(['A', 'B']))
    expect(editor.mount).toHaveBeenLastCalledWith('C', 'Test block', {})
    await putCaretOn(new Set(['A', 'B', 'C']))
    expect(setFocused).toHaveBeenLastCalledWith(null)
    expect(editor.mount).toHaveBeenCalledTimes(3)
  })

  it('drops the caret from the text that could not be saved, but not one moved on', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    dayOf('DAY_1', 'C')
    const { editor, setFocused } = setup(day)
    highlight(day)
    for (const [id, dropped] of [
      ['A', 1],
      ['C', 0],
    ] as const) {
      vi.mocked(removeHighlight).mockResolvedValue(false)
      useBlockStore.setState({ focusedBlockId: id })
      editor.unmount.mockClear()
      setFocused.mockClear()
      press('Delete')
      await Promise.resolve()
      await Promise.resolve()
      expect(editor.unmount).toHaveBeenCalledTimes(dropped)
      expect(setFocused.mock.calls).toEqual(dropped === 1 ? [[null]] : [])
    }
  })
})
