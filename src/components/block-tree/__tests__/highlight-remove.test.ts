/**
 * What removing a highlight leaves, where the browser cannot show it: a write that fails, a text over
 * the cap, the kinds of block. Dragging one and pressing the keys is `e2e/copy-blocks.spec.ts`'s.
 * The backend is the tauri mock.
 */

import { invoke } from '@tauri-apps/api/core'
import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { blocksLeft, removeHighlight } from '@/components/block-tree/highlight-remove'
import type { TextSpan } from '@/editor/click-caret'
import { contentExtensions } from '@/editor/use-roving-editor'
import { MAX_CAPTURE_TEXT_BYTES } from '@/hooks/useDeepLinkRouter'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import type { FlatBlock } from '@/lib/tree-utils'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/notify', () => ({ notify: Object.assign(vi.fn(), { error: vi.fn() }) }))
type PageStore = ReturnType<typeof createPageBlockStore>
const mounted = vi.hoisted(() => [] as [string, PageStore][])
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  forEachPageStore: (fn: (pageId: string, store: PageStore) => void) =>
    mounted.forEach(([pageId, store]) => fn(pageId, store)),
}))

const mockedInvoke = vi.mocked(invoke)
const schema = getSchema([
  Document,
  ...Object.values(
    contentExtensions({
      resolveTagName: (id) => id,
      resolveBlockTitle: (id) => id,
      resolveBlockStatus: () => 'active',
      resolveTagStatus: () => 'active',
      onNavigate: () => {},
      onTagClick: () => {},
      searchTags: () => [],
      onCreateTag: (name) => Promise.resolve(name),
      searchPages: () => [],
      onCreatePage: (label) => Promise.resolve(label),
      searchBlockRefs: () => [],
      listInputRules: false,
    }),
  ).flat(),
])

const SPACE = SEED_IDS.SPACE_PERSONAL
type Line = readonly [depth: number, text: string]

/** A mounted page of `lines`, and its blocks. */
async function pageOf(...lines: Line[]): Promise<{ pageId: string; blocks: FlatBlock[] }> {
  const pageId = dispatch('create_page_in_space', {
    parentId: null,
    content: `Page ${mounted.length}`,
    spaceId: SPACE,
  }) as string
  const above: string[] = [pageId]
  for (const [depth, content] of lines) {
    const { id } = dispatch('create_block', {
      blockType: 'content',
      content,
      parentId: above[depth],
      index: null,
      scope: { kind: 'active', space_id: SPACE },
    }) as { id: string }
    above[depth + 1] = id
  }
  const store = createPageBlockStore(pageId)
  await store.getState().load()
  mounted.push([pageId, store])
  return { pageId, blocks: store.getState().blocks }
}

/** The page as the backend holds it. */
async function stored(pageId: string): Promise<Line[]> {
  const store = createPageBlockStore(pageId)
  await store.getState().load()
  return store.getState().blocks.map(({ depth, content }) => [depth, content ?? ''])
}

const putCaret = vi.fn()

/** `blocks` highlighted from character `from` of the first to character `to` of the last; null is its edge. */
function over(
  blocks: FlatBlock[],
  from: number | null,
  to: number | null,
  cutInto: FlatBlock[] = [],
  attachedAfter: FlatBlock[] = [],
) {
  return blocks.map((block, i) => {
    const span: TextSpan = {
      from: i === 0 && from !== null ? { textOffset: from, bias: 'after' } : null,
      to: i === blocks.length - 1 && to !== null ? { textOffset: to, bias: 'before' } : null,
    }
    return {
      block,
      style: 'none' as const,
      span,
      cutInto: cutInto.includes(block),
      attachedAfter: attachedAfter.includes(block),
      touched: false,
    }
  })
}

/** Remove that text. */
function remove(
  blocks: FlatBlock[],
  from: number | null,
  to: number | null,
  cutInto: FlatBlock[] = [],
  attachedAfter: FlatBlock[] = [],
  replacement?: Parameters<typeof removeHighlight>[3],
): Promise<boolean> {
  const highlighted = over(blocks, from, to, cutInto, attachedAfter)
  return removeHighlight(highlighted, schema, putCaret, replacement)
}

beforeEach(async () => {
  vi.clearAllMocks()
  mounted.length = 0
  await answerInvokeFromMock(mockedInvoke)
  useSpaceStore.setState({ currentSpaceId: SPACE })
  useUndoStore.setState({ pages: new Map() })
})

/** Make `command` fail. */
function refuse(command: 'edit_block' | 'merge_blocks' | 'move_blocks_batch'): void {
  const fallback = mockedInvoke.getMockImplementation() as typeof invoke
  mockedInvoke.mockImplementation(
    mockInvokeCommands(
      { [command]: () => Promise.reject(new Error('refused')) },
      { fallback: (cmd, args) => fallback(cmd, args as Record<string, unknown>) },
    ),
  )
}

describe('removeHighlight', () => {
  it('puts what is typed where it began, formatted as the text there, in one undo step', async () => {
    const { pageId, blocks } = await pageOf([0, 'a **bold word**'], [0, 'between'], [0, 'the end'])
    expect(await remove(blocks, 6, 4, [], [], 'X')).toBe(true)
    expect(await stored(pageId)).toEqual([[0, 'a **boldX**end']])
    expect(putCaret).toHaveBeenLastCalledWith({
      id: blocks[0]?.id,
      content: 'a **boldX**end',
      pos: 8,
    })
    expect(useUndoStore.getState().pages.get(pageId)?.undoStack).toHaveLength(1)
  })

  it('types in the end that has a text, and over two that have none changes nothing', async () => {
    const query = '{{query tag:x}}'
    const { pageId, blocks } = await pageOf([0, query], [0, 'the end'], [0, query])
    const [first, middle, last] = blocks as [FlatBlock, FlatBlock, FlatBlock]
    const before = await stored(pageId)
    expect(await remove(blocks, null, null, [first, last], [], 'X')).toBe(true)
    expect(await stored(pageId)).toEqual(before)
    expect(putCaret).not.toHaveBeenCalled()

    expect(await remove([first, middle], null, 4, [first], [], 'X')).toBe(true)
    expect(await stored(pageId)).toEqual([
      [0, query],
      [0, 'Xend'],
      [0, query],
    ])
    expect(putCaret).toHaveBeenCalledWith({ id: middle.id, content: 'Xend', pos: 2 })
  })

  it('takes a paste into its undo step, also one of blocks', async () => {
    const { pageId, blocks } = await pageOf([0, 'one two'], [0, 'three four'])
    const store = mounted[0]?.[1] as PageStore
    const before = await stored(pageId)
    const paste = async () => {
      const [anchor] = store.getState().blocks as [FlatBlock]
      await store.getState().pasteBlocks(anchor.id, { kind: 'text', text: 'pasted' } as never)
    }
    expect(await remove(blocks, 4, 6, [], [], paste)).toBe(true)
    expect(await stored(pageId)).toEqual([
      [0, 'one four'],
      [0, 'pasted'],
    ])
    expect(useUndoStore.getState().pages.get(pageId)?.undoStack).toHaveLength(1)
    await useUndoStore.getState().undo(pageId)
    expect(await stored(pageId)).toEqual(before)
    // Any other paste keeps a step of its own.
    await store.getState().load()
    await paste()
    await paste()
    expect(useUndoStore.getState().pages.get(pageId)?.undoStack).toHaveLength(2)
  })

  it('takes a highlighted picture’s file along, in the same undo step', async () => {
    const { pageId, blocks } = await pageOf([0, 'the sea'], [0, 'below'])
    const line = blocks[0] as FlatBlock
    const { id } = dispatch('add_attachment_with_bytes', {
      blockId: line.id,
      filename: 'cat.png',
      mimeType: 'image/png',
      bytes: 'aGk=',
    }) as { id: string }
    const files = () => dispatch('list_attachments', { blockId: line.id }) as unknown[]
    const store = mounted[0]?.[1] as PageStore
    const text = `the sea ![a cat](attachment:${id})`
    await store.getState().edit(line.id, text)
    useUndoStore.setState({ pages: new Map() })

    expect(await remove(store.getState().blocks, 3, 2)).toBe(true)
    expect(await stored(pageId)).toEqual([[0, 'thelow']])
    expect(files()).toEqual([])

    await useUndoStore.getState().undo(pageId)
    expect((await stored(pageId))[0]).toEqual([0, text])
    expect(files()).toHaveLength(1)
  })

  it.each([
    ['a heading and a paragraph join', '# one two', 4, 'three four', 6, ['# one four'], 5],
    ['two quotes join', '> one two', 4, '> three four', 6, ['> one four'], 6],
    ['a quote and a paragraph do not', '> one two', 4, 'three four', 6, ['> one ', 'four'], 6],
    ['two kinds of list do not', '- one two', 4, '1. three four', 6, ['- one ', '1. four'], 7],
    [
      'two tables do not',
      '| a1 | b1 |\n| --- | --- |\n| a2 | b2 |',
      7,
      '| c1 | d1 |\n| --- | --- |\n| c2 | d2 |',
      5,
      ['| a1 | b1 |\n| --- | --- |\n| a2 | b |', '| 2 | d2 |\n| --- | --- |'],
      expect.any(Number),
    ],
    [
      'a link before the words stays, with nothing to join',
      `[[${SEED_IDS.PAGE_QUICK_NOTES}]]one`,
      0,
      '```\ntwo\n```',
      null,
      [`[[${SEED_IDS.PAGE_QUICK_NOTES}]]`],
      2,
    ],
  ])('%s', async (_, first, from, last, to, left, pos) => {
    const { pageId, blocks } = await pageOf([0, first], [0, 'between'], [0, last])
    expect(await remove(blocks, from, to)).toBe(true)
    expect((await stored(pageId)).map(([, text]) => text)).toEqual(left)
    expect(putCaret.mock.calls).toEqual([[{ id: blocks[0]?.id, content: left[0], pos }]])
  })

  it('blocks highlighted whole leave one empty line, and code blocks none', async () => {
    const { pageId, blocks } = await pageOf([0, 'one'], [0, 'two'], [0, 'below'])
    await remove(blocks.slice(0, 2), null, null)
    expect(await stored(pageId)).toEqual([
      [0, ''],
      [0, 'below'],
    ])

    const code = await pageOf([0, '```\none\n```'], [0, 'two'], [0, 'below'])
    // A code block's fences are left of it: only one that shows no code is empty.
    await remove(code.blocks.slice(0, 2), null, null)
    expect(await stored(code.pageId)).toEqual([[0, 'below']])
    expect(putCaret).toHaveBeenLastCalledWith(
      new Set(code.blocks.slice(0, 2).map((block) => block.id)),
    )
  })

  it.each([
    ['ends that join', ['one', 'two', 'end'], 1, 2, false, ['one']],
    ['blocks highlighted whole', ['one', 'two'], null, null, false, ['one']],
    ['a file after the last', ['one', 'two'], null, null, true, ['two']],
    ['code highlighted whole', ['```\none\n```', 'two'], null, null, false, []],
  ])('tells before a cut which blocks it leaves: %s', async (_, texts, from, to, file, left) => {
    const { pageId, blocks } = await pageOf(...texts.map((text): Line => [0, text]))
    const ends: Parameters<typeof over> = [blocks, from, to, [], file ? blocks.slice(-1) : []]
    const expected = blocks
      .filter(({ content }) => left.includes(content ?? ''))
      .map(({ id }) => id)

    expect(await blocksLeft(over(...ends), schema)).toEqual(new Set(expected))

    await remove(...ends)
    const store = createPageBlockStore(pageId)
    await store.getState().load()
    expect(store.getState().blocks.map(({ id }) => id)).toEqual(expected)
  })

  it('code highlighted in one block leaves the code around it', async () => {
    const { pageId, blocks } = await pageOf([0, '```\none two three\n```'])
    await remove(blocks, 4, 8)
    expect(await stored(pageId)).toEqual([[0, '```\none three\n```']])
  })

  it('ends whose one text would be over the cap are trimmed', async () => {
    const half = MAX_CAPTURE_TEXT_BYTES / 2
    const one = `${'é'.repeat(half / 2)} one`
    const { pageId, blocks } = await pageOf(
      [0, one],
      [0, 'between'],
      [0, `two ${'x'.repeat(half)}`],
    )
    await remove(blocks, half / 2 + 1, 3)
    expect(await stored(pageId)).toEqual([
      [0, `${'é'.repeat(half / 2)} `],
      [0, ` ${'x'.repeat(half)}`],
    ])
    putCaret.mockClear()
    const fits = await pageOf([0, one], [0, `two ${'x'.repeat(half)}`])
    await remove(fits.blocks, half / 2, 4)
    expect(await stored(fits.pageId)).toEqual([[0, 'é'.repeat(half / 2) + 'x'.repeat(half)]])
  })

  it('what follows the highlight under a block that goes stays, in its order', async () => {
    const { pageId, blocks } = await pageOf(
      [0, 'top'],
      [1, 'first one'],
      [1, 'goes'],
      [2, 'last one'],
      [3, 'under last'],
      [2, 'after last'],
      [3, 'under it'],
      [1, 'below'],
    )
    await remove(blocks.slice(1, 4), 6, 5)
    expect(await stored(pageId)).toEqual([
      [0, 'top'],
      [1, 'first one'],
      [2, 'under last'],
      [2, 'after last'],
      [3, 'under it'],
      [1, 'below'],
    ])
  })

  it('what folds hide goes where it was, before what the last block holds', async () => {
    const { pageId, blocks } = await pageOf(
      [0, 'first one'],
      [1, 'folded first'],
      [0, 'goes'],
      [1, 'folded'],
      [1, 'folded too'],
      [0, 'last one'],
      [1, 'under last'],
      [0, 'below'],
    )
    const [first, , goes, , , last] = blocks as FlatBlock[]
    await remove([first, goes, last] as FlatBlock[], 6, 5)
    expect(await stored(pageId)).toEqual([
      [0, 'first one'],
      [1, 'folded first'],
      [1, 'folded'],
      [1, 'folded too'],
      [1, 'under last'],
      [0, 'below'],
    ])
  })

  it('no block goes deeper than it was', async () => {
    const { pageId, blocks } = await pageOf(
      [0, 'top'],
      [1, 'over'],
      [2, 'first one'],
      [1, 'last one'],
      [2, 'under last'],
      [1, 'below'],
    )
    await remove(blocks.slice(2, 4), 6, 5)
    expect(await stored(pageId)).toEqual([
      [0, 'top'],
      [1, 'over'],
      [2, 'first one'],
      [2, 'under last'],
      [1, 'below'],
    ])
    const code = await pageOf([0, '```\none\n```'], [1, 'folded'], [0, 'last one'])
    await remove([code.blocks[0], code.blocks[2]] as FlatBlock[], null, 5)
    expect(await stored(code.pageId)).toEqual([
      [0, 'folded'],
      [0, 'one'],
    ])
  })

  it('over two pages the children go to the nearest block that stays in their own', async () => {
    const upper = await pageOf([0, 'upper one'])
    const lower = await pageOf([0, 'top'], [1, 'goes'], [2, 'folded'], [1, 'last one'], [1, 'on'])
    const [, goes, , last] = lower.blocks as [FlatBlock, FlatBlock, FlatBlock, FlatBlock]
    mounted.reverse()
    await remove([...upper.blocks, goes, last], 6, 5)
    expect(await stored(upper.pageId)).toEqual([[0, 'upper ']])
    expect(await stored(lower.pageId)).toEqual([
      [0, 'top'],
      [1, 'folded'],
      [1, 'one'],
      [1, 'on'],
    ])
    const steps = () =>
      [upper, lower].map(
        ({ pageId }) => useUndoStore.getState().pages.get(pageId)?.undoStack.length,
      )
    expect(steps()).toEqual([1, 1])

    await useUndoStore.getState().undo(lower.pageId)
    expect(steps()).toEqual([0, 0])
    expect(await stored(upper.pageId)).toEqual([[0, 'upper one']])
    expect(await stored(lower.pageId)).toEqual([
      [0, 'top'],
      [1, 'goes'],
      [2, 'folded'],
      [1, 'last one'],
      [1, 'on'],
    ])
  })

  it('over two pages a last block highlighted whole goes', async () => {
    const upper = await pageOf([0, 'upper one'])
    const lower = await pageOf([0, 'goes'], [0, 'on'])
    expect(await remove([...upper.blocks, lower.blocks[0] as FlatBlock], 6, null)).toBe(true)
    expect(await stored(upper.pageId)).toEqual([[0, 'upper ']])
    expect(await stored(lower.pageId)).toEqual([[0, 'on']])
  })

  it('the caret stays on the first page, or goes nowhere', async () => {
    const upper = await pageOf([0, 'goes'], [0, 'embed'])
    const lower = await pageOf([0, 'lower one'], [0, 'on'])
    const [goes, embed] = upper.blocks as [FlatBlock, FlatBlock]
    const [last] = lower.blocks as [FlatBlock]
    mounted.reverse()
    await remove([embed, last], null, 6, [embed])
    expect(await stored(lower.pageId)).toEqual([
      [0, 'one'],
      [0, 'on'],
    ])
    expect(putCaret).not.toHaveBeenCalled()

    await remove([goes, { ...last, content: 'one' }], null, 1)
    expect(putCaret.mock.calls).toEqual([[new Set([goes.id])]])
  })

  it('a file under the last block keeps it, and the lines do not join', async () => {
    const { pageId, blocks } = await pageOf([0, 'one two'], [0, 'three'])
    await remove(blocks, 4, null, [], blocks.slice(1))
    expect(await stored(pageId)).toEqual([
      [0, 'one '],
      [0, ''],
    ])
  })

  it('leaves a block it cannot take a part of', async () => {
    const { pageId, blocks } = await pageOf([0, 'embed'], [0, 'goes'], [0, 'one two'])
    const [embed, , last] = blocks as [FlatBlock, FlatBlock, FlatBlock]
    await remove(blocks, null, 4, [embed])
    expect(await stored(pageId)).toEqual([
      [0, 'embed'],
      [0, 'two'],
    ])
    expect(putCaret).toHaveBeenCalledWith({ id: last.id, content: 'two', pos: 1 })

    await remove([embed, { ...last, content: 'two' }], null, 1, [embed])
    expect(await stored(pageId)).toEqual([
      [0, 'embed'],
      [0, 'wo'],
    ])

    mockedInvoke.mockClear()
    putCaret.mockClear()
    expect(await remove([embed], null, null, [embed])).toBe(true)
    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(putCaret).not.toHaveBeenCalled()
  })

  it('two trims of one block are two undo steps, however close', async () => {
    const { pageId, blocks } = await pageOf([0, 'one two three'])
    const clock = vi.spyOn(Date, 'now')
    clock.mockReturnValue(1_000_000)
    await remove(blocks, 7, null)
    clock.mockReturnValue(2_000_000)
    await remove(mounted[0]?.[1].getState().blocks ?? [], 3, null)
    clock.mockRestore()
    expect(await stored(pageId)).toEqual([[0, 'one']])
    await useUndoStore.getState().undo(pageId)
    expect(await stored(pageId)).toEqual([[0, 'one two']])
  })

  it.each([
    ['the join', 'merge_blocks' as const, 'one two'],
    ['a trim', 'edit_block' as const, '```\none two\n```'],
  ])('removes no block when %s fails', async (_, command, first) => {
    const { pageId, blocks } = await pageOf([0, first], [0, 'between'], [0, 'three four'])
    const before = await stored(pageId)
    refuse(command)
    expect(await remove(blocks, 4, 6)).toBe(false)
    expect(await stored(pageId)).toEqual(before)
    // The text it was made from, for the backend to keep what another device wrote since.
    const sent = mockedInvoke.mock.calls.find(([cmd]) => cmd === command)?.[1]
    expect(JSON.stringify(sent)).toContain(JSON.stringify(first).slice(1, -1))
  })

  it('changes nothing when a block it hides cannot be moved out', async () => {
    const { pageId, blocks } = await pageOf(
      [0, 'one two'],
      [0, 'goes'],
      [1, 'folded'],
      [0, 'three four'],
    )
    const before = await stored(pageId)
    refuse('move_blocks_batch')
    const shown = blocks.filter(({ content }) => content !== 'folded')
    expect(await remove(shown, 4, 6)).toBe(false)
    expect(await stored(pageId)).toEqual(before)
    expect(putCaret).not.toHaveBeenCalled()
  })
})
