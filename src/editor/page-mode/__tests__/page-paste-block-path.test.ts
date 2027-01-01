/**
 * Page mode's paste of text only block mode's block path reads (#6033,
 * `page-paste.ts`): which pastes go there, the splice of the block pasted
 * into, the paste through `paste_blocks` against the mock backend, one line
 * and several, a refusal that keeps the text, and the caret once it landed.
 */

import { invoke } from '@tauri-apps/api/core'
import { Editor } from '@tiptap/core'
import { AllSelection, NodeSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { pasteForms } from '@/editor/extensions/copy-forms'
import { idMinter, posIn, rowsOf } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { FakeTasks } from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { copyPageBlocks, pasteAfterBlock } from '@/editor/page-mode/page-copy'
import { pageDocContent } from '@/editor/page-mode/page-document'
import { pageModeExtensions } from '@/editor/page-mode/page-mode-extensions'
import {
  type BlockPathPaste,
  caretAtJoin,
  goesToBlockPath,
  landOnBlockPath,
  makeRoom,
  mapPaste,
  pageSplice,
  pasteAsText,
} from '@/editor/page-mode/page-paste'
import type { PageTaskSource } from '@/editor/page-mode/page-tasks'
import { copiedDocumentText } from '@/editor/pasted-input'
import type { AttachmentRow, BlockRow, PasteInput } from '@/lib/bindings'
import { lastCopied } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const SCOPE = { kind: 'active', space_id: 'SPACE_PERSONAL' } as const
const noPickerItems = () => Promise.resolve([])

let editor: Editor | null = null
const routed: BlockPathPaste[] = []

beforeEach(() => {
  vi.mocked(invoke).mockImplementation(async (cmd, args) => dispatch(cmd, args))
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  routed.length = 0
})

afterEach(() => {
  editor?.destroy()
  editor = null
  vi.restoreAllMocks()
})

/** A page in the mock backend holding one top-level block per text, and their ids. */
function seedPage(texts: readonly string[]): { pageId: string; ids: string[] } {
  seedBlocks()
  const pageId = dispatch('create_page_in_space', {
    parentId: null,
    content: 'Pasted into',
    spaceId: SCOPE.space_id,
  }) as string
  const ids = texts.map(
    (content) =>
      (
        dispatch('create_block', {
          blockType: 'content',
          content,
          parentId: pageId,
          index: null,
          scope: SCOPE,
        }) as BlockRow
      ).id,
  )
  return { pageId, ids }
}

/** Page mode over `blocks`, its block-path pastes taken into `routed`. */
function open(
  blocks: ReadonlyArray<{ id: string; depth: number; content: string | null }>,
  tasks?: PageTaskSource,
) {
  const mintId = idMinter()
  editor = new Editor({
    element: document.createElement('div'),
    extensions: pageModeExtensions({
      resolveTagName: (id) => `#${id}`,
      resolveBlockTitle: (id) => id,
      resolveBlockStatus: () => 'active',
      resolveTagStatus: () => 'active',
      searchTags: noPickerItems,
      searchPages: noPickerItems,
      searchBlockRefs: noPickerItems,
      onCreatePage: () => Promise.resolve(''),
      onCreateTag: () => Promise.resolve(''),
      onNavigate: () => {},
      onTagClick: () => {},
      placeholder: '',
      mintId,
      blockPath: (pasted) => routed.push(pasted),
      ...(tasks && { tasks }),
    }),
    content: pageDocContent(blocks, mintId),
  })
  return editor
}

/** Page mode over the seeded `texts`, the caret `offset` characters into the first. */
function openSeeded(texts: readonly string[], offset: number) {
  const seeded = seedPage(texts)
  const ed = open(seeded.ids.map((id, i) => ({ id, depth: 0, content: texts[i] ?? '' })))
  ed.commands.setTextSelection(posIn(ed, 0, offset))
  return { ...seeded, ed }
}

/** Paste `text` as Ctrl+V does with only text on the clipboard. */
function paste(ed: Editor, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => (type === 'text/plain' ? text : ''), files: [] },
  })
  ed.view.dom.dispatchEvent(event)
}

const contentOf = (id: string): string | null =>
  (dispatch('get_block', { blockId: id }) as BlockRow).content

/** The ids of the pages titled `title`. */
const pagesTitled = (title: string): string[] =>
  (dispatch('list_all_pages_in_space', { scope: SCOPE, tagIds: null }) as BlockRow[])
    .filter((p) => p.content === title)
    .map((p) => p.id)

/** The page's top-level blocks' texts as the backend holds them, in order. */
const storedTexts = (pageId: string): Array<string | null> =>
  (
    dispatch('load_page_subtree', { rootBlockId: pageId, scope: SCOPE }) as { blocks: BlockRow[] }
  ).blocks
    .filter((b) => b.parent_id === pageId)
    .toSorted((x, y) => (x.position ?? 0) - (y.position ?? 0))
    .map((b) => b.content)

describe('which pastes go to block mode’s block path', () => {
  // The caret is `at` characters into 'Hello': 5 is after it, 0 where the block starts.
  it.each([
    ['one line naming a page', 'see [[Fresh page]]', 5, true],
    ['one line holding a foreign form', 'a ^^mark^^', 5, true],
    ['lines naming a page', 'one\n\nsee [[Fresh page]]', 5, true],
    ['list lines naming a page, after text', '- one\n- see [[Fresh page]]', 5, true],
    ['one list line naming a page, where the block starts', '- see [[Fresh page]]', 0, true],
    ['one plain line', 'see me', 5, false],
    ['plain lines', 'one\n\ntwo', 5, false],
    ['one list line naming a page, after text', '- see [[Fresh page]]', 5, true],
    ['front matter alone naming a page', '---\nup: "[[Fresh page]]"\n---', 5, false],
  ])('%s: %s', (_, text, at, expected) => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello' }])
    ed.commands.setTextSelection(posIn(ed, 0, at))
    expect(goesToBlockPath(text, ed.state.selection)).toBe(expected)
  })

  it('takes none inside a table, which the splice would cut', () => {
    const ed = open([
      { id: 'A', depth: 0, content: '| a | b |\n| --- | --- |\n| c | d |' },
      { id: 'B', depth: 0, content: 'two' },
    ])
    ed.commands.setTextSelection(posIn(ed, 0, 3))
    expect(goesToBlockPath('see [[Fresh page]]', ed.state.selection)).toBe(false)
    ed.commands.setTextSelection({ from: posIn(ed, 1, 1), to: posIn(ed, 1, 2) })
    expect(goesToBlockPath('see [[Fresh page]]', ed.state.selection)).toBe(true)
  })

  it('takes none over two blocks, which the splice would join', () => {
    const ed = open([
      { id: 'A', depth: 0, content: 'one' },
      { id: 'B', depth: 0, content: 'two' },
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 1), to: posIn(ed, 1, 2) })
    expect(goesToBlockPath('see [[Fresh page]]', ed.state.selection)).toBe(true)
    ed.commands.setTextSelection({ from: posIn(ed, 0, 1), to: posIn(ed, 1, 2) })
    expect(goesToBlockPath('see [[Fresh page]]', ed.state.selection)).toBe(false)
  })

  it('hands such a paste over, with the range pasted over, and leaves the document alone', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello world' }])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 6), to: posIn(ed, 0, 11) })

    paste(ed, 'see [[Fresh page]]')

    expect(routed).toEqual([
      {
        blockId: 'A',
        input: { kind: 'text', text: 'see [[Fresh page]]' },
        from: posIn(ed, 0, 6),
        to: posIn(ed, 0, 11),
      },
    ])
    expect(rowsOf(ed.state.doc)).toEqual([['A', 0, 'Hello world']])
  })

  it('keeps a plain-text paste (Shift) and a paste naming nothing in the document', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello ' }])
    ed.commands.setTextSelection(posIn(ed, 0, 6))

    ed.view.pasteText('see [[Fresh page]]')
    paste(ed, ' and more')

    expect(routed).toEqual([])
    expect(rowsOf(ed.state.doc)).toEqual([['A', 0, 'Hello see \\[\\[Fresh page\\]\\] and more']])
  })
})

describe('the splice of the block pasted into', () => {
  it('is its text before and after the range, as block mode’s, and none once the range left it', () => {
    const ed = open([
      { id: 'A', depth: 0, content: 'Hello **bold** world' },
      { id: 'B', depth: 0, content: 'two' },
    ])
    const range: BlockPathPaste = {
      blockId: 'A',
      input: { kind: 'text', text: 'x' },
      from: posIn(ed, 0, 8),
      to: posIn(ed, 0, 9),
    }
    expect(pageSplice(ed.state.doc, range)).toEqual({
      before: 'Hello **bo**',
      after: '**d** world',
      remaining: 'Hello **bod** world',
    })
    expect(pageSplice(ed.state.doc, { ...range, blockId: 'B' })).toBeNull()
  })

  it('is none once the block was split inside the range, whose end is then in the next block', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello world' }])
    const range: BlockPathPaste = {
      blockId: 'A',
      input: { kind: 'text', text: 'x' },
      from: posIn(ed, 0, 2),
      to: posIn(ed, 0, 8),
    }
    const split = ed.state.tr.split(posIn(ed, 0, 5), 2)

    mapPaste(range, split.mapping)

    expect(pageSplice(split.doc, range)).toBeNull()
  })

  it('stays on the range pasted over, before text typed at it', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello world' }])
    const at = posIn(ed, 0, 6)
    const range: BlockPathPaste = {
      blockId: 'A',
      input: { kind: 'text', text: 'x' },
      from: at,
      to: at,
    }
    const typed = ed.state.tr.insertText('typed ', at).insertText('>> ', posIn(ed, 0, 0))

    mapPaste(range, typed.mapping)

    expect(range).toEqual({ ...range, from: at + 3, to: at + 3 })
  })
})

describe('a paste through paste_blocks', () => {
  it('one line: links a new page in the block pasted into, spliced where it was pasted', async () => {
    const { pageId, ids, ed } = openSeeded(['Hello world', 'next'], 'Hello '.length)
    const [anchor, next] = ids as [string, string]
    const store = createPageBlockStore(pageId)
    await store.getState().load()
    paste(ed, 'see [[Fresh page]] ')
    const [pasted] = routed as [BlockPathPaste]

    const landed = await landOnBlockPath(ed.view, pasted, store.getState().pasteBlocks)

    const [fresh] = pagesTitled('Fresh page')
    expect(fresh).toBeDefined()
    expect(storedTexts(pageId)).toEqual([`Hello see [[${fresh}]] world`, 'next'])
    expect(landed).toEqual({ ids: [anchor], after: 'world' })
    expect(contentOf(next)).toBe('next')
  })

  it('several lines after a line: links the pages in the new blocks below it', async () => {
    const { pageId, ids, ed } = openSeeded(['Hello ', 'next'], 'Hello '.length)
    const store = createPageBlockStore(pageId)
    await store.getState().load()
    paste(ed, 'see [[Fresh page]]\n\nand [[Other page|other]]')

    const landed = await landOnBlockPath(
      ed.view,
      routed[0] as BlockPathPaste,
      store.getState().pasteBlocks,
    )

    const [fresh] = pagesTitled('Fresh page')
    const [other] = pagesTitled('Other page')
    expect(storedTexts(pageId)).toEqual([
      'Hello ',
      `see [[${fresh}]]`,
      `and [[${other}|other]]`,
      'next',
    ])
    expect(landed?.ids).toHaveLength(2)
    expect(landed?.ids).not.toContain(ids[0])
    expect(landed?.after).toBe('')
  })

  it.each([
    ['one line', 'see [[Fresh page]] ', ['Hello see \\[\\[Fresh page\\]\\] world', 'next']],
    [
      'several lines',
      'see [[Fresh page]]\n\nand [[Other page|other]] ',
      ['Hello see \\[\\[Fresh page\\]\\]\\\n\\\nand \\[\\[Other page|other\\]\\] world', 'next'],
    ],
  ])(
    'refused, %s: logs it, and the text goes in as text, so none is lost',
    async (_, text, shown) => {
      const { pageId, ed } = openSeeded(['Hello world', 'next'], 'Hello '.length)
      const store = createPageBlockStore(pageId)
      await store.getState().load()
      const refusal = new Error('the paste would nest too deep')
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        if (cmd === 'paste_blocks') throw refusal
        return dispatch(cmd, args)
      })
      const error = vi.spyOn(logger, 'error')
      paste(ed, text)

      const landed = await landOnBlockPath(
        ed.view,
        routed[0] as BlockPathPaste,
        store.getState().pasteBlocks,
      )

      expect(landed).toBeNull()
      expect(error).toHaveBeenCalledWith(
        'page-blocks',
        'Failed to paste blocks',
        expect.objectContaining({ anchorBlockId: routed[0]?.blockId }),
        refusal,
      )
      expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual(shown)
      expect(storedTexts(pageId)).toEqual(['Hello world', 'next'])
      expect(pagesTitled('Fresh page')).toEqual([])
    },
  )
})

describe('the caret once a paste landed', () => {
  /** The page as the store holds it once `text` landed `offset` characters into 'Hello world'. */
  async function landedPage(text: string) {
    const { pageId, ed } = openSeeded(['Hello world', 'next'], 'Hello '.length)
    const store = createPageBlockStore(pageId)
    await store.getState().load()
    paste(ed, text)
    const pasted = routed[0] as BlockPathPaste
    const landed = await landOnBlockPath(ed.view, pasted, store.getState().pasteBlocks)
    ed.destroy()
    const shown = open(store.getState().blocks)
    shown.commands.setTextSelection(posIn(shown, 0, 'Hello '.length))
    return { ed: shown, pasted, landed: landed as NonNullable<typeof landed> }
  }

  it('goes into the last block pasted, before the text that followed the range, in view', async () => {
    const { ed, pasted, landed } = await landedPage('one\n\ntwo [[Fresh page]] ')
    const dispatched = vi.spyOn(ed.view, 'dispatch')

    caretAtJoin(ed.view, pasted, landed)

    const { $head } = ed.state.selection
    expect($head.index(0)).toBe(1)
    expect($head.parent.textBetween(0, $head.parentOffset, '', '￼')).toBe('two ￼ ')
    expect(dispatched.mock.calls.map(([tr]) => tr.scrolledIntoView)).toEqual([true])
  })

  it('stays where it is once it left the block pasted into', async () => {
    const { ed, pasted, landed } = await landedPage('one\n\ntwo [[Fresh page]] ')
    ed.commands.setTextSelection(posIn(ed, 2, 1))

    caretAtJoin(ed.view, pasted, landed)

    expect(ed.state.selection.head).toBe(posIn(ed, 2, 1))
  })
})

describe('the pastes block mode’s block path does not take', () => {
  it('takes none over a rule, which is no text to splice', () => {
    const ed = open([{ id: 'A', depth: 0, content: '---\n\nHello' }])
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 1)))
    expect(goesToBlockPath('see [[Fresh page]]', ed.state.selection)).toBe(false)
  })

  it('keeps a plain-text paste (Shift) from the keyboard in the document', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello ' }])
    ed.commands.setTextSelection(posIn(ed, 0, 6))
    // Page mode leaves a key to the browser while the editor has no focus.
    document.body.append(ed.view.dom)
    ed.view.focus()

    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))
    paste(ed, 'see [[Fresh page]]')
    ed.view.dom.remove()

    expect(routed).toEqual([])
    expect(rowsOf(ed.state.doc)).toEqual([['A', 0, 'Hello see \\[\\[Fresh page\\]\\]']])
  })
})

describe('the splice of a range at its block’s edges', () => {
  it('is the block’s text up to a range from its start and after a range to its end, none outside a block', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello world' }])
    const start = 1
    const end = start + ed.state.doc.child(0).content.size
    const range = (from: number, to: number): BlockPathPaste => ({
      blockId: 'A',
      input: { kind: 'text', text: 'x' },
      from,
      to,
    })

    expect(pageSplice(ed.state.doc, range(start, posIn(ed, 0, 6)))).toEqual({
      before: '',
      after: 'world',
      remaining: 'world',
    })
    expect(pageSplice(ed.state.doc, range(posIn(ed, 0, 6), end))).toEqual({
      before: 'Hello ',
      after: '',
      remaining: 'Hello ',
    })
    expect(pageSplice(ed.state.doc, range(0, 0))).toBeNull()
  })
})

/** Copy or cut `ed`'s selection, or paste, as the keys do, with the clipboard `data`. */
function send(ed: Editor, type: 'copy' | 'cut' | 'paste', data: DataTransfer): void {
  ed.view.dom.dispatchEvent(
    new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
  )
}

describe('blocks of ours pasted in page mode (#7964)', () => {
  const PAGE = [
    { id: 'A', depth: 0, content: 'task' },
    { id: 'A1', depth: 1, content: 'its child' },
    { id: 'B', depth: 0, content: 'other' },
    { id: 'C', depth: 0, content: 'stays' },
  ]

  /** Cut from `from` to `to` in a page, then open another and paste there. */
  function cutThenPasteElsewhere(from: [number, number], to: [number, number]): DataTransfer {
    const ed = open(PAGE)
    ed.commands.setTextSelection({ from: posIn(ed, ...from), to: posIn(ed, ...to) })
    const data = new DataTransfer()
    send(ed, 'cut', data)
    ed.destroy()
    const other = open([{ id: 'X', depth: 0, content: 'line' }])
    other.commands.setTextSelection(posIn(other, 0, 4))
    send(other, 'paste', data)
    return data
  }

  it('that were cut whole on another page go to the block path with their ids, a child with its parent', () => {
    const data = cutThenPasteElsewhere([0, 0], [2, 'other'.length])

    expect(routed).toEqual([
      expect.objectContaining({
        blockId: 'X',
        input: {
          kind: 'blocks',
          text: copiedDocumentText(data.getData('text/html'), ''),
          cut: ['A', 'B'],
        },
      }),
    ])
  })

  it('selected whole take their files along, and one selected in part does not', () => {
    const tasks = new FakeTasks()
    const file = (id: string) => ({ id, filename: `${id}.png` }) as AttachmentRow
    tasks.attachments.take({ A: [file('ATT1')], A1: [file('ATT2')], B: [file('ATT3')] })
    const ed = open(PAGE, tasks)
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, 2, 3) })
    const data = new DataTransfer()
    send(ed, 'copy', data)

    expect(copiedDocumentText(data.getData('text/html'), '')).toBe(
      'task\n  attachments:: [ATT1.png](attachment:ATT1)\n\n' +
        '  + its child\n    attachments:: [ATT2.png](attachment:ATT2)\n\noth\n',
    )
    expect(data.getData('text/plain')).toBe('- task\n  - its child\n\noth\n')
  })

  it('that were cut in part are text of the document pasted into', () => {
    cutThenPasteElsewhere([0, 1], [0, 3])

    expect(routed).toEqual([])
    expect(rowsOf((editor as Editor).state.doc)).toEqual([['X', 0, 'lineas']])
  })

  it('that were cut on this page keep their ids in its document', () => {
    const ed = open(PAGE)
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, 1, 'its child'.length) })
    const data = new DataTransfer()
    send(ed, 'cut', data)
    ed.commands.setTextSelection(ed.state.doc.content.size - 2)
    ed.view.someProp('handleKeyDown', (f) =>
      f(ed.view, new KeyboardEvent('keydown', { key: 'Enter' })),
    )
    send(ed, 'paste', data)

    expect(routed).toEqual([])
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual(
      expect.arrayContaining(['A', 'A1', 'B', 'C']),
    )
  })
})

describe('whole blocks cut and pasted in their page (#7964)', () => {
  /** A page holding `rows` by name, which is also each block's text. */
  function openRows(rows: ReadonlyArray<[name: string, depth: number]>, tasks?: PageTaskSource) {
    seedBlocks()
    const pageId = dispatch('create_page_in_space', {
      parentId: null,
      content: 'Cut from',
      spaceId: SCOPE.space_id,
    }) as string
    const above: string[] = [pageId]
    const names = new Map<string, string>()
    const blocks = rows.map(([content, depth]) => {
      const block = dispatch('create_block', {
        blockType: 'content',
        content,
        parentId: above[depth],
        index: null,
        scope: SCOPE,
      }) as BlockRow
      above[depth + 1] = block.id
      names.set(block.id, content)
      return { id: block.id, depth, content }
    })
    const ed = open(blocks, tasks)
    const idOf = (name: string) => blocks.find(({ content }) => content === name)?.id as string
    /** Each block by the name of the one it was, `new` for one it was not. */
    const shown = (): Array<[string, number]> =>
      rowsOf(ed.state.doc).map(([id, depth]) => [names.get(id) ?? 'new', depth])
    return { ed, idOf, shown }
  }

  /** Cut the blocks `names`, with what is under them, as the menu does. */
  async function cutBlocks({ ed, idOf }: ReturnType<typeof openRows>, names: string[]) {
    await copyPageBlocks(ed.view, names.map(idOf), true)
  }

  /** Paste what is on the clipboard as Ctrl+V does. */
  function pasteCopied(ed: Editor): void {
    const { text, html } = lastCopied() as NonNullable<ReturnType<typeof lastCopied>>
    pasteForms(ed.view, text, html)
  }

  it.each([
    [
      'at the end of a line, below what is under it',
      5,
      [
        ['line', 1],
        ['under', 2],
        ['cut', 1],
        ['kid', 2],
        ['last', 0],
      ],
    ],
    [
      'inside a line, below it',
      2,
      [
        ['line', 1],
        ['under', 2],
        ['cut', 1],
        ['kid', 2],
        ['last', 0],
      ],
    ],
    [
      'at the start of a line, above it',
      0,
      [
        ['cut', 1],
        ['kid', 2],
        ['line', 1],
        ['under', 2],
        ['last', 0],
      ],
    ],
  ])('move there under their ids, at its depth: %s', async (_, offset, moved) => {
    const page = openRows([
      ['top', 0],
      ['line', 1],
      ['under', 2],
      ['cut', 0],
      ['kid', 1],
      ['last', 0],
    ])
    const { ed, shown } = page
    await cutBlocks(page, ['cut'])
    const left = shown()
    ed.commands.setTextSelection(posIn(ed, 1, Math.min(offset, 'line'.length)))

    pasteCopied(ed)

    expect(shown()).toEqual([['top', 0], ...moved])
    const { $head } = ed.state.selection
    expect([$head.parent.textContent, $head.parentOffset]).toEqual(['kid', 'kid'.length])
    ed.commands.undo()
    expect(shown()).toEqual(left)
    expect(routed).toEqual([])
  })

  it('take the place of an empty block under their ids, the first deeper than the next', async () => {
    const page = openRows([
      ['one', 0],
      ['deep', 1],
      ['two', 0],
      ['', 0],
      ['last', 0],
    ])
    const { ed, shown } = page
    await cutBlocks(page, ['deep', 'two'])
    ed.commands.setTextSelection(posIn(ed, 1, 0))

    pasteCopied(ed)

    expect(shown()).toEqual([
      ['one', 0],
      ['deep', 1],
      ['two', 0],
      ['last', 0],
    ])
  })

  it('the first with a file stays a block when part of a later one was cut too, and is copied when pasted again', () => {
    const tasks = new FakeTasks()
    const { ed, idOf, shown } = openRows(
      [
        ['photo', 0],
        ['two', 0],
        ['three', 0],
        ['last', 0],
      ],
      tasks,
    )
    tasks.attachments.take({
      [idOf('photo')]: [{ id: 'ATT1', filename: 'a.png' } as AttachmentRow],
    })
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, 2, 2) })
    const data = new DataTransfer()
    send(ed, 'cut', data)
    expect(shown()).toEqual([
      ['three', 0],
      ['last', 0],
    ])
    ed.commands.setTextSelection(posIn(ed, 1, 'last'.length))

    send(ed, 'paste', data)

    expect(shown()).toEqual([
      ['three', 0],
      ['last', 0],
      ['photo', 0],
      ['two', 0],
      ['new', 0],
    ])
    expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual([
      'ree',
      'last',
      'photo',
      'two',
      'th',
    ])
    expect(routed).toEqual([])
    send(ed, 'paste', data)
    expect(routed.map(({ input }) => input.text)).toEqual([
      'photo\n  attachments:: [a.png](attachment:ATT1)\n\ntwo\n\nth\n',
    ])
  })

  it('without files, cut with parts of others, paste as the same text each time', () => {
    const { ed } = openRows([
      ['one more', 0],
      ['two', 0],
      ['three four', 0],
      ['last', 0],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 4), to: posIn(ed, 2, 5) })
    const data = new DataTransfer()
    send(ed, 'cut', data)
    ed.commands.setTextSelection(posIn(ed, 1, 'last'.length))

    send(ed, 'paste', data)
    send(ed, 'paste', data)

    expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual([
      'one  four',
      'lastmore',
      'two',
      'threemore',
      'two',
      'three',
    ])
    expect(routed).toEqual([])
  })

  it('come from a deeper level to that of the line', async () => {
    const page = openRows([
      ['top', 0],
      ['kid', 1],
      ['last', 0],
    ])
    await cutBlocks(page, ['kid'])
    page.ed.commands.setTextSelection(posIn(page.ed, 1, 'last'.length))

    pasteCopied(page.ed)

    expect(page.shown()).toEqual([
      ['top', 0],
      ['last', 0],
      ['kid', 0],
    ])
  })

  it('from the menu after a block: one undo takes back the paste and not what was typed before', async () => {
    const page = openRows([
      ['one', 0],
      ['cut', 0],
      ['last', 0],
    ])
    const { ed, idOf, shown } = page
    await cutBlocks(page, ['cut'])
    ed.commands.setTextSelection(posIn(ed, 0, 3))
    ed.commands.insertContent('!')
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(lastCopied()?.text as string)
    // Each step past the time in which the history joins two by itself.
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000))

    await pasteAfterBlock(ed.view, idOf('one'))

    expect(shown()).toEqual([
      ['one', 0],
      ['cut', 0],
      ['last', 0],
    ])
    ed.commands.undo()
    expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual(['one!', 'last'])
  })

  it('from the menu, a picture goes to a block of its own', async () => {
    const { ed, idOf } = openRows([
      ['one', 0],
      ['last', 0],
    ])
    // As WebKitGTK answers.
    vi.spyOn(navigator.clipboard, 'read').mockRejectedValue(new Error('not allowed'))
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('')
    const picture = { name: 'image.png', size_bytes: 1, bytes: btoa('x') }
    vi.mocked(invoke).mockImplementation(async (cmd, args) =>
      cmd === 'read_outside_files' ? [picture] : dispatch(cmd, args),
    )
    const pasted: Array<[number, string[]]> = []
    ed.view.dom.addEventListener('paste', (event) => {
      const files = Array.from((event as ClipboardEvent).clipboardData?.files ?? [])
      pasted.push([ed.state.selection.$from.index(0), files.map((file) => file.name)])
    })

    await pasteAfterBlock(ed.view, idOf('one'))

    expect(pasted).toEqual([[1, ['image.png']]])
    expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual(['one', '', 'last'])
  })

  it('from the menu, says that a clipboard the web view refuses could not be pasted', async () => {
    const { ed, idOf } = openRows([['one', 0]])
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh AppleWebKit/605.1.15')
    vi.spyOn(navigator.clipboard, 'read').mockRejectedValue(new Error('not allowed'))
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('')
    const said = vi.spyOn(notify, 'error')

    await pasteAfterBlock(ed.view, idOf('one'))

    expect(said.mock.calls).toEqual([[t('error.pasteBlocksFailed')]])
    expect(rowsOf(ed.state.doc)).toHaveLength(1)
  })

  /** Copy or cut block `index` of the page, one line, as the menu does. */
  const byMenu = (ed: Editor, index: number, cut: boolean) =>
    copyPageBlocks(ed.view, [rowsOf(ed.state.doc)[index]?.[0] as string], cut)
  /** The same by a key, its words selected. */
  const byKey = async (ed: Editor, index: number, cut: boolean) => {
    const end = ed.state.doc.child(index).textContent.length
    ed.commands.setTextSelection({ from: posIn(ed, index, 0), to: posIn(ed, index, end) })
    send(ed, cut ? 'cut' : 'copy', new DataTransfer())
  }

  it.each([
    ['the menu, as a block of its own', byMenu, 'last', 1],
    ['a key, as words of the block pasted into', byKey, 'samelast', 0],
  ])('stay away once a block that reads the same is copied: %s', async (_, take, text, blocks) => {
    const { ed } = openRows([
      ['same', 0],
      ['last', 0],
      ['same', 0],
    ])
    const [, last, twin] = rowsOf(ed.state.doc).map(([id]) => id)
    await take(ed, 0, true)
    const left = ed.state.doc.childCount
    await take(ed, left - 1, false)
    ed.commands.setTextSelection(posIn(ed, left - 2, 0))

    pasteCopied(ed)

    expect(rowsOf(ed.state.doc).slice(left - 2)).toEqual([
      [last, 0, text],
      [twin, 0, 'same'],
    ])
    expect(routed).toHaveLength(blocks)
  })

  it('go to the block path as a copy when pasted again', async () => {
    const page = openRows([
      ['cut', 0],
      ['kid', 1],
      ['last', 0],
    ])
    const { ed, idOf, shown } = page
    await cutBlocks(page, ['cut'])
    ed.commands.setTextSelection(posIn(ed, 0, 4))
    pasteCopied(ed)
    const moved = shown()
    ed.commands.setTextSelection(posIn(ed, 0, 4))
    pasteCopied(ed)

    expect(shown()).toEqual(moved)
    expect(routed.map(({ blockId, input }) => [blockId, input.kind])).toEqual([
      [idOf('last'), 'blocks'],
    ])
  })
})

describe('blocks of ours pasted where the block path cannot take them, or needs room first (#7964)', () => {
  /** Put `texts` on the clipboard as blocks copied in another page. */
  function copyBlocksOf(...texts: string[]): DataTransfer {
    const ed = open([...texts, 'end'].map((content, i) => ({ id: `S${i}`, depth: 0, content })))
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, texts.length, 0) })
    const data = new DataTransfer()
    send(ed, 'copy', data)
    ed.destroy()
    return data
  }

  const TWO = [
    { id: 'A', depth: 0, content: 'Hello world' },
    { id: 'B', depth: 0, content: 'next' },
  ]
  const texts = (ed: Editor) => rowsOf(ed.state.doc).map(([, , markdown]) => markdown)

  it('over words of a line, leave the document as it is until they land, with no room made', () => {
    const data = copyBlocksOf('one', 'two')
    const ed = open(TWO)
    const range = { from: posIn(ed, 0, 6), to: posIn(ed, 0, 11) }
    ed.commands.setTextSelection(range)

    send(ed, 'paste', data)

    expect(routed).toEqual([expect.objectContaining({ blockId: 'A', ...range })])
    expect(routed[0]?.over).toBeFalsy()
    expect(texts(ed)).toEqual(['Hello world', 'next'])
  })

  it('over several blocks, take those out first, and a paste made later has an undo of its own', () => {
    const data = copyBlocksOf('one', 'two')
    const ed = open(TWO)
    ed.commands.setTextSelection({ from: posIn(ed, 0, 5), to: posIn(ed, 1, 4) })

    send(ed, 'paste', data)

    const at = posIn(ed, 0, 5)
    expect(routed).toEqual([
      expect.objectContaining({ blockId: 'A', from: at, to: at, over: expect.anything() }),
    ])
    expect(texts(ed)).toEqual(['Hello'])
    paste(ed, '- later')
    expect(texts(ed)).toEqual(['Hello', 'later'])
    ed.commands.undo()
    expect(texts(ed)).toEqual(['Hello'])
    ed.commands.undo()
    expect(texts(ed)).toEqual(['Hello world', 'next'])
  })

  it('leave an undo of its own to a paste made after typing where room was made', () => {
    const ed = open(TWO)
    ed.view.dispatch(makeRoom(ed.state.tr.delete(posIn(ed, 0, 5), posIn(ed, 0, 11))))
    ed.commands.setTextSelection(posIn(ed, 0, 5))
    ed.commands.insertContent(' typed')

    paste(ed, '- later')
    ed.commands.undo()

    expect(texts(ed)).toEqual(['Hello typed', 'next'])
  })

  it('over a rule, take its place in the document', () => {
    const data = copyBlocksOf('one', 'two')
    const ed = open([{ id: 'A', depth: 0, content: '---' }])
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 1)))

    send(ed, 'paste', data)

    expect(routed).toEqual([])
    expect(texts(ed)).toEqual(['one', 'two'])
  })

  it('in a list, go in as its lines, and one block as its text with its look', () => {
    const lines = copyBlocksOf('one', '**two**')
    const line = copyBlocksOf('**bold**')
    const LIST = [{ id: 'A', depth: 0, content: '- item' }]
    const ed = open(LIST)
    ed.commands.setTextSelection(posIn(ed, 0, 2 + 'item'.length))
    send(ed, 'paste', line)
    expect(texts(ed)).toEqual(['- item**bold**'])
    ed.destroy()

    const other = open(LIST)
    other.commands.setTextSelection(posIn(other, 0, 2 + 'item'.length))
    send(other, 'paste', lines)

    expect(texts(other)).toEqual(['- itemone\n  two'])
    expect(routed).toEqual([])
    other.commands.insertContent('!')
    expect(texts(other)).toEqual(['- itemone\n  two!'])
  })

  it('in a list, words copied over a line break keep the space after them', () => {
    const words = new DataTransfer()
    const source = open([{ id: 'S', depth: 0, content: 'one\ntwo three' }])
    source.commands.setTextSelection({ from: posIn(source, 0, 0), to: posIn(source, 0, 8) })
    send(source, 'copy', words)
    source.destroy()
    const ed = open([{ id: 'A', depth: 0, content: '- item' }])
    ed.commands.setTextSelection(posIn(ed, 0, 2))

    send(ed, 'paste', words)

    expect(texts(ed)).toEqual(['- one\n  two item'])
  })

  it('in a list, leave no empty line where the clipboard ends lines as Windows does', () => {
    const copy = copyBlocksOf('one', 'two')
    copy.setData('text/plain', copy.getData('text/plain').replaceAll('\n', '\r\n'))
    const ed = open([{ id: 'A', depth: 0, content: '- item' }])
    ed.commands.setTextSelection(posIn(ed, 0, 2 + 'item'.length))

    send(ed, 'paste', copy)

    expect(texts(ed)).toEqual(['- itemone\n  two'])
  })

  it('from a list to the next block, one undo takes the paste back', () => {
    const data = copyBlocksOf('one', 'two')
    const ed = open([{ id: 'A', depth: 0, content: '- item' }, ...TWO.slice(1)])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 4), to: posIn(ed, 1, 2) })

    send(ed, 'paste', data)

    expect(texts(ed)).toEqual(['- itone\n  twoxt'])
    ed.commands.undo()
    expect(texts(ed)).toEqual(['- item', 'next'])
  })
})

describe('a paste put in as text', () => {
  it('goes over the range it was pasted over, wherever the caret went since', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello world' }])
    ed.commands.setTextSelection(posIn(ed, 0, 0))

    pasteAsText(ed.view, {
      blockId: 'A',
      input: { kind: 'text', text: 'there' },
      from: posIn(ed, 0, 6),
      to: posIn(ed, 0, 11),
    })

    expect(rowsOf(ed.state.doc)).toEqual([['A', 0, 'Hello there']])
  })

  it('goes nowhere once the page closed', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello world' }])
    const { view } = ed
    const range: BlockPathPaste = {
      blockId: 'A',
      input: { kind: 'text', text: 'there' },
      from: posIn(ed, 0, 6),
      to: posIn(ed, 0, 11),
    }
    ed.destroy()
    editor = null

    expect(() => pasteAsText(view, range)).not.toThrow()
  })
})

describe('a paste whose range left its block', () => {
  it('goes in as text, and the backend pastes none of it', async () => {
    const { pageId, ids, ed } = openSeeded(['Hello world', 'next'], 'Hello '.length)
    const store = createPageBlockStore(pageId)
    await store.getState().load()
    paste(ed, 'see [[Fresh page]] ')
    const pasted = { ...(routed[0] as BlockPathPaste), blockId: ids[1] as string }

    const landed = await landOnBlockPath(ed.view, pasted, store.getState().pasteBlocks)

    expect(landed).toBeNull()
    expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual([
      'Hello see \\[\\[Fresh page\\]\\] world',
      'next',
    ])
    expect(storedTexts(pageId)).toEqual(['Hello world', 'next'])
  })

  it('reaches paste_blocks as text', async () => {
    const { pageId, ed } = openSeeded(['Hello world'], 'Hello '.length)
    const store = createPageBlockStore(pageId)
    await store.getState().load()
    paste(ed, 'see [[Fresh page]] ')
    const inputs: PasteInput[] = []

    await landOnBlockPath(ed.view, routed[0] as BlockPathPaste, (anchor, input, splice) => {
      inputs.push(input)
      return store.getState().pasteBlocks(anchor, input, splice)
    })

    expect(inputs).toEqual([{ kind: 'text', text: 'see [[Fresh page]] ' }])
  })
})

describe('the caret once moved blocks took the place of the empty block pasted into', () => {
  it('goes to the end of the last of them', () => {
    const ed = open([
      { id: 'M', depth: 0, content: 'moved' },
      { id: 'B', depth: 0, content: 'next' },
    ])
    ed.commands.setTextSelection(posIn(ed, 1, 0))

    caretAtJoin(
      ed.view,
      { blockId: 'GONE', input: { kind: 'text', text: 'x' }, from: 0, to: 0 },
      { ids: ['M'], after: '' },
    )

    const { $head } = ed.state.selection
    expect([$head.index(0), $head.parentOffset]).toEqual([0, 'moved'.length])
  })
})

describe('the caret once a paste landed, by the document alone', () => {
  const pasted: BlockPathPaste = {
    blockId: 'A',
    input: { kind: 'text', text: 'x' },
    from: 0,
    to: 0,
  }

  it('goes before the text that followed one line, in the block pasted into', () => {
    const ed = open([
      { id: 'A', depth: 0, content: 'Hello there world' },
      { id: 'B', depth: 0, content: 'next' },
    ])
    ed.commands.setTextSelection(posIn(ed, 0, 0))

    caretAtJoin(ed.view, pasted, { ids: ['A'], after: 'world' })

    expect(ed.state.selection.head).toBe(posIn(ed, 0, 'Hello there '.length))
  })

  it('goes to the end of the last block pasted when no text followed, not into the next', () => {
    const ed = open([
      { id: 'A', depth: 0, content: 'Hello' },
      { id: 'C', depth: 0, content: 'there' },
      { id: 'B', depth: 0, content: 'next' },
    ])
    ed.commands.setTextSelection(posIn(ed, 0, 0))

    caretAtJoin(ed.view, pasted, { ids: ['A', 'C'], after: '' })

    expect(ed.state.selection.head).toBe(posIn(ed, 1, 'there'.length))
  })

  it('goes from a rule selected in the block pasted into', () => {
    const ed = open([{ id: 'A', depth: 0, content: '---\n\ntext' }])
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 1)))

    caretAtJoin(ed.view, pasted, { ids: ['A'], after: '' })

    const { $head } = ed.state.selection
    expect([$head.parent.textContent, $head.parentOffset]).toEqual(['text', 'text'.length])
  })

  it('takes what was typed since under a pasted divider, from another block', () => {
    const ed = open([
      { id: 'A', depth: 0, content: '---' },
      { id: 'B', depth: 0, content: 'next' },
    ])
    ed.commands.setTextSelection(posIn(ed, 1, 2))

    caretAtJoin(ed.view, pasted, { ids: ['A'], after: '' }, 'typed')

    const first = ed.state.doc.child(0)
    const types: string[] = []
    first.forEach((node) => types.push(node.type.name))
    expect([types, first.textContent]).toEqual([['horizontalRule', 'paragraph'], 'typed'])
  })

  it('adds no line under a pasted divider when nothing was typed since', () => {
    const ed = open([
      { id: 'A', depth: 0, content: '---' },
      { id: 'B', depth: 0, content: 'next' },
    ])
    ed.commands.setTextSelection(posIn(ed, 1, 2))

    caretAtJoin(ed.view, pasted, { ids: ['A'], after: '' })

    expect(rowsOf(ed.state.doc)).toEqual([
      ['A', 0, '---'],
      ['B', 0, 'next'],
    ])
    expect(ed.state.selection.head).toBe(posIn(ed, 1, 2))
  })

  it('stays where it is when the page is all selected, or the last block pasted is not shown yet', () => {
    const ed = open([{ id: 'A', depth: 0, content: 'Hello world' }])
    ed.view.dispatch(ed.state.tr.setSelection(new AllSelection(ed.state.doc)))
    caretAtJoin(ed.view, pasted, { ids: ['A'], after: '' })
    expect(ed.state.selection.toJSON()).toEqual({ type: 'all' })

    ed.commands.setTextSelection(posIn(ed, 0, 2))
    caretAtJoin(ed.view, pasted, { ids: ['UNSHOWN'], after: '' })
    expect(ed.state.selection.head).toBe(posIn(ed, 0, 2))
    caretAtJoin(ed.view, pasted, { ids: ['UNSHOWN'], after: '' }, 'y')
    expect(ed.state.doc.textContent).toBe('Heyllo world')
  })

  it.each([
    { from: 'the block pasted into', caret: 0, at: ['Hello there X Yworld'.length - 5, 0] },
    { from: 'another block, and leaves it there', caret: 1, at: [2, 1] },
  ])('takes what was typed since to the join from $from', ({ caret, at: [offset, index] }) => {
    const ed = open([
      { id: 'A', depth: 0, content: 'Hello there world' },
      { id: 'B', depth: 0, content: 'next' },
    ])
    ed.commands.setTextSelection(posIn(ed, caret, 2))

    // The view has no focus, so the Enter goes in as a space.
    caretAtJoin(ed.view, pasted, { ids: ['A'], after: 'world' }, 'X\nY')

    expect(ed.state.doc.textBetween(0, ed.state.doc.content.size, '|')).toBe(
      'Hello there X Yworld|next',
    )
    expect(ed.state.selection.head).toBe(posIn(ed, index as number, offset as number))
  })
})
