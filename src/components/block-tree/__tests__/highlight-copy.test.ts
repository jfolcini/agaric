/** Which words of which blocks a highlight takes. Dragging one is `e2e/copy-blocks.spec.ts`'s. */

import { invoke } from '@tauri-apps/api/core'
import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock, makePropertyRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { copyHighlight, highlightedBlocks } from '@/components/block-tree/highlight-copy'
import { ownCopy, rememberCut } from '@/editor/pasted-input'
import type { AttachmentRow, PropertyRow } from '@/lib/bindings'
import type { CopiedForms } from '@/lib/clipboard'
import { createPageBlockStore } from '@/stores/page-blocks'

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
  return { ...actual, writeCopy }
})

const schema = getSchema([Document, Paragraph, Text])

/** Rows as the tree draws them; one named after `…` is out of view, so it shows no text. */
function show(...days: [id: string, depth: number, style?: string][][]): void {
  for (const [day, rows] of days.entries()) {
    const store = createPageBlockStore(`DAY_${day}`)
    store.setState({
      blocks: rows.map(([id, depth]) => makeBlock({ id, depth, content: `${id} text` })),
    })
    mounted.push(store)
    const list = document.createElement('ul')
    list.innerHTML = rows
      .map(
        ([id, , style = 'none']) =>
          `<li data-block-id="${id}" data-list="${style}">${
            id.startsWith('far')
              ? ''
              : `<div class="block-static" data-block-id="${id}"><p>${id} text</p></div>`
          }</li>`,
      )
      .join('')
    document.body.append(list)
  }
}

/** Highlight from `offset` in block `from` to `end` in block `to`, and copy it. */
async function copied(
  from: string,
  offset: number,
  to: string,
  end: number,
  staying?: ReadonlySet<string>,
): Promise<unknown> {
  const words = (id: string) => document.querySelector(`li[data-block-id="${id}"] p`)?.firstChild
  getSelection()?.setBaseAndExtent(words(from) as Node, offset, words(to) as Node, end)
  await copyHighlight(highlightedBlocks(), schema, staying)
  return writeCopy.mock.calls[0]?.[0].text
}

/** What the backend lists as attached, by block. */
let attached: Record<string, AttachmentRow[]> = {}
/** And its properties. */
let properties: Record<string, PropertyRow[]> = {}

beforeEach(() => {
  attached = {}
  properties = {}
  stubInvoke(vi.mocked(invoke), {
    list_attachments_batch: ({ blockIds }) =>
      Object.fromEntries(
        Object.entries(attached).filter(([id]) => (blockIds as string[]).includes(id)),
      ),
    get_batch_properties: () => properties,
  })
  mounted.length = 0
  writeCopy.mockClear()
})

afterEach(() => {
  getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})

describe('copyHighlight', () => {
  it('takes part of the first and last block and all between, over two days and out of view', async () => {
    show(
      [
        ['one', 0],
        ['far', 1, 'bullet'],
      ],
      [['two', 0, 'ordered']],
    )
    expect(await copied('one', 2, 'two', 5)).toBe('- e text\n  - far text\n1. two t\n')
  })

  describe('the files of the blocks it holds', () => {
    beforeEach(() => {
      show([
        ['one', 0],
        ['two', 0],
        ['last', 0],
      ])
      const file = (id: string) => [{ id, filename: `${id}.png` } as AttachmentRow]
      attached = { one: file('ATT1'), two: file('ATT2'), last: file('ATT3') }
      properties = { one: [makePropertyRow({ key: 'image_alignment', value_text: 'left' })] }
      document
        .querySelector('li[data-block-id="last"]')
        ?.insertAdjacentHTML('beforeend', '<div data-testid="attachment-section">ATT3.png</div>')
    })
    const TWO = 'two text\n  attachments:: [ATT2.png](attachment:ATT2)\n\n'
    const text = () => (writeCopy.mock.lastCall as unknown as [CopiedForms])[0].documentText

    it('go with those it holds whole, not with one it ends before the file of', async () => {
      await copied('one', 0, 'last', 'last text'.length)
      expect(text()).toBe(
        'one text\n  image_alignment:: left\n  attachments:: [ATT1.png](attachment:ATT1)\n\n' +
          `${TWO}last text\n`,
      )
      const asked = vi.mocked(invoke).mock.calls.find(([cmd]) => cmd === 'list_attachments_batch')
      expect(asked?.[1]).toEqual({ blockIds: ['one', 'two'] })
    })

    it('stay with one it starts inside', async () => {
      await copied('one', 2, 'last', 3)
      expect(text()).toBe(`e text\n\n${TWO}las\n`)
    })

    it('stay with one that stays when it is cut', async () => {
      await copied('one', 0, 'last', 3, new Set(['one']))
      expect(text()).toBe(`one text\n\n${TWO}las\n`)
    })
  })

  it('leaves out a block it only touches the edge of', async () => {
    show([
      ['one', 0],
      ['two', 0],
      ['three', 0],
    ])
    expect(await copied('one', 8, 'three', 0)).toBe('two text')
  })

  it('nothing highlighted is no block, and no copy', async () => {
    show([['one', 0]])
    expect(highlightedBlocks()).toEqual([])
    await copyHighlight([], schema)
    expect(writeCopy).not.toHaveBeenCalled()
  })

  it('is words: they are not the blocks cut last, though they read the same', async () => {
    show([
      ['one', 0],
      ['two', 0],
    ])
    await copied('one', 0, 'two', 8)
    const [copy] = writeCopy.mock.calls[0] as unknown as [
      { html: string; text: string; documentText: string },
    ]
    rememberCut(['one', 'two'], copy.documentText)
    expect(ownCopy(copy.html, copy.text)).toMatchObject({ cut: ['one', 'two'] })
    await copyHighlight(highlightedBlocks(), schema)
    expect(ownCopy(copy.html, copy.text)).toMatchObject({ kind: 'blocks', cut: [] })
  })
})

describe('highlightedBlocks', () => {
  // `far` stands in for an embed: its row shows words that are not in its text.
  it.each([
    ['ends in the middle of', 'one', 2, 'far', 3, [false, true]],
    ['ends after the last word of', 'one', 2, 'far', 5, [false, false]],
    ['starts in the middle of', 'far', 2, 'two', 3, [true, false]],
    ['starts before the first word of', 'far', 0, 'two', 3, [false, false]],
    ['goes over', 'one', 2, 'two', 3, [false, false, false]],
  ])('tells when it %s an embed', (_, from, offset, to, end, cutInto) => {
    show([
      ['one', 0],
      ['far', 0],
      ['two', 0],
    ])
    const row = document.querySelector('li[data-block-id="far"]') as HTMLElement
    row.innerHTML = '<span> </span><p>words</p><span> </span>'
    const words = (id: string) => document.querySelector(`li[data-block-id="${id}"] p`)?.firstChild
    getSelection()?.setBaseAndExtent(words(from) as Node, offset, words(to) as Node, end)
    expect(highlightedBlocks().map((highlighted) => highlighted.cutInto)).toEqual(cutInto)
  })

  it.each([
    ['starts after the last letter of', 8, [true, false]],
    ['takes the last letter of', 7, [false, false]],
  ])('tells when it %s the first block', (_, offset, touched) => {
    show([['one', 0]], [['two', 0]])
    const words = (id: string) => document.querySelector(`li[data-block-id="${id}"] p`)?.firstChild
    getSelection()?.setBaseAndExtent(words('one') as Node, offset, words('two') as Node, 3)
    expect(highlightedBlocks().map((highlighted) => highlighted.touched)).toEqual(touched)
  })

  it.each([
    ['ends before', 0, [true, true]],
    ['goes over', 1, [false, false]],
  ])('tells when it %s a picture, in the text or attached', (_, offset, expected) => {
    show([
      ['one', 0],
      ['far', 0],
    ])
    const row = document.querySelector('li[data-block-id="far"]') as HTMLElement
    row.innerHTML = '<p><img></p>'
    const one = document.querySelector('li[data-block-id="one"] p')?.firstChild as Node
    const covered = () => {
      getSelection()?.setBaseAndExtent(one, 2, row.querySelector('p') as Node, offset)
      return highlightedBlocks().at(-1)
    }
    const { cutInto } = covered() ?? {}
    row.innerHTML = '<div class="block-static" data-block-id="far"><p><img>far text</p></div>'
    expect(covered()?.cutInto).toBe(cutInto)
    row.innerHTML = '<p data-testid="attachment-section"><img></p>'
    const { attachedAfter } = covered() ?? {}
    expect([cutInto, attachedAfter]).toEqual(expected)
  })
})
