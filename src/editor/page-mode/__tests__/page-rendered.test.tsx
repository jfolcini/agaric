/**
 * Page mode's query and embed blocks: which text block mode
 * draws as results, the results each block's view draws in its place over the
 * mock backend, and the arrows that step into such a block.
 *
 * Equivalent mutant, accepted: the extension's name, which nothing looks up.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, within } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { serialize } from '@/editor/markdown-serializer'
import {
  blockId,
  caret,
  openPage,
  posIn,
  press,
  type Row,
  rowsOf,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import {
  blockEl,
  FakeTasks,
  mountNodeViews,
  SCOPE,
  seedPage,
  settleReads,
} from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { RENDERED, renderedText } from '@/editor/page-mode/page-rendered'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const A = blockId(1)
const B = blockId(2)
const C = blockId(3)

const QUERY = '{{query tag:work}}'
const WELCOME = 'Welcome to Agaric! This is your personal knowledge base.'
const embedOf = (id: string) => `{{embed ((${id}))}}`

vi.mock('@/editor/markdown-serializer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/editor/markdown-serializer')>()
  return { ...actual, serialize: vi.fn(actual.serialize) }
})

const mockedInvoke = vi.mocked(invoke)

let teardown: (() => void) | null = null

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IntersectionObserver', undefined)
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
})

afterEach(() => {
  teardown?.()
  teardown = null
  vi.unstubAllGlobals()
})

function mount(rows: readonly Row[], tasks = new FakeTasks()) {
  const mounted = mountNodeViews(rows, tasks)
  teardown = () => {
    mounted.unmount()
    mounted.editor.destroy()
  }
  return mounted
}

/** What block `id`'s results list. */
function results(container: HTMLElement, id: string): string[] {
  return [
    ...blockEl(container, id).querySelectorAll(
      '.page-block-rendered [data-testid="query-result-item"]',
    ),
  ].map((item) => item.textContent ?? '')
}

describe('renderedText', () => {
  function textOf(markdown: string): string | null {
    const editor = openPage([[A, 0, markdown]])
    const text = renderedText(editor.state.doc.child(0))
    editor.destroy()
    return text
  }

  it('is a query’s or an embed’s whole text, the block or the page form', () => {
    expect(textOf(QUERY)).toBe(QUERY)
    expect(textOf(embedOf(B))).toBe(embedOf(B))
    expect(textOf(`{{embed [[${B}]]}}`)).toBe(`{{embed [[${B}]]}}`)
    // Block mode's embed sniff trims the text.
    expect(textOf(`  ${embedOf(B)}`)).toBe(`  ${embedOf(B)}`)
  })

  it('serialises only a block whose text opens with `{{`: every block drawn asks', () => {
    const editor = openPage([
      [A, 0, '**plain**'],
      [B, 0, `  ${QUERY}`],
    ])
    vi.mocked(serialize).mockClear()

    renderedText(editor.state.doc.child(0))
    expect(serialize).not.toHaveBeenCalled()
    renderedText(editor.state.doc.child(1))
    expect(serialize).toHaveBeenCalledTimes(1)
    editor.destroy()
  })

  it('is null for plain text, a half-typed token, another `{{` token or one with text after it', () => {
    expect(textOf('plain')).toBeNull()
    expect(textOf('{{query tag:work')).toBeNull()
    expect(textOf('{{querytag:work}}')).toBeNull()
    expect(textOf('{{query tag:work}} more')).toBeNull()
    expect(textOf('{{embed ((x)) y}}')).toBeNull()
    expect(textOf('{{template x}}')).toBeNull()
    expect(textOf(`[[${B}]] {{query tag:work}}`)).toBeNull()
    expect(textOf('')).toBeNull()
  })
})

describe('a query or an embed in its block', () => {
  it('draws block mode’s results and embed after the text, outside it, with no a11y violations', async () => {
    const { container } = mount([
      [A, 0, 'first'],
      [B, 0, QUERY],
      [C, 0, embedOf(SEED_IDS.BLOCK_GS_1)],
    ])
    await settleReads()

    expect(results(container, B)).toHaveLength(4)
    const embed = within(blockEl(container, C)).getByTestId('embed-container')
    expect(embed).toHaveTextContent(WELCOME)
    for (const id of [B, C]) {
      const block = blockEl(container, id)
      const drawn = block.querySelector('.page-block-rendered') as HTMLElement
      expect(block).toHaveAttribute(RENDERED, '')
      expect(drawn.contentEditable).toBe('false')
      expect(drawn.previousElementSibling).toHaveClass('page-block-content')
    }
    expect(blockEl(container, A)).not.toHaveAttribute(RENDERED)
    expect(blockEl(container, A).querySelector('.page-block-rendered')).toBeNull()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('an embed of a page draws the page’s blocks', async () => {
    const embedded = seedPage(['alpha', 'beta'], 'Embedded page')
    const { container } = mount([[A, 0, `{{embed [[${embedded.pageId}]]}}`]])
    await settleReads()

    const embed = within(blockEl(container, A)).getByTestId('embed-container')
    expect(embed).toHaveTextContent('alpha')
    expect(embed).toHaveTextContent('beta')
  })

  it('an embed of a page that cannot be read says so with a Retry, one that is gone has none, and only the failure is logged', async () => {
    const embedded = seedPage(['alpha'], 'Embedded page')
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'get_block' && (args as { blockId: string }).blockId === embedded.pageId) {
        throw new Error('database locked')
      }
      return dispatch(cmd, args)
    })
    const { container, editor } = mount([
      [A, 0, `{{embed [[${embedded.pageId}]]}}`],
      [B, 0, '{{embed [[01JZZZZZZZZZZZZZZZZZZZZZZZ]]}}'],
    ])
    await settleReads()

    const unread = within(blockEl(container, A)).getByTestId('embed-failed')
    expect(unread).toHaveTextContent(t('embed.loadFailed'))
    expect(within(unread).getByRole('button', { name: t('action.retry') })).toBeVisible()
    const gone = within(blockEl(container, B)).getByTestId('embed-unresolved')
    expect(gone).toHaveTextContent(t('embed.unresolved'))
    expect(within(gone).queryByRole('button')).toBeNull()
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'EmbedContainer',
      'embed target fetch failed',
      { targetId: embedded.pageId },
      expect.any(Error),
    )
    expect(rowsOf(editor.state.doc)).toEqual([
      [A, 0, `{{embed [[${embedded.pageId}]]}}`],
      [B, 0, '{{embed [[01JZZZZZZZZZZZZZZZZZZZZZZZ]]}}'],
    ])
  })

  it('a click on the results puts the caret in the text, through the block’s edit', async () => {
    const tasks = new FakeTasks()
    const { container } = mount(
      [
        [A, 0, 'first'],
        [B, 0, QUERY],
      ],
      tasks,
    )
    await settleReads()

    fireEvent.click(
      blockEl(container, B).querySelector('[data-testid="query-result-item"]') as Element,
    )

    expect(tasks.edit).toHaveBeenCalledWith(B)
  })
})

describe('the arrows into a block drawn as its results', () => {
  function open() {
    return mount([
      [A, 0, 'first'],
      [B, 0, QUERY],
      [C, 0, 'last'],
    ])
  }

  /** Press `key` with the browser's caret at the edge of its textblock towards `side`. */
  function arrow(editor: Editor, key: string, side: string, init: KeyboardEventInit = {}) {
    const edge = vi.spyOn(editor.view, 'endOfTextblock').mockImplementation((dir) => dir === side)
    let taken = false
    act(() => {
      taken = press(editor, key, init)
    })
    edge.mockRestore()
    return taken
  }

  const caretBlock = (editor: Editor) => editor.state.selection.$head.index(0)

  it('Down and Right from the block before step in at its start; Up and Left from the one after, at its end', () => {
    const { editor } = open()
    const end = QUERY.length

    for (const [from, key, side, offset] of [
      [0, 'ArrowDown', 'down', 0],
      [0, 'ArrowRight', 'right', 0],
      [2, 'ArrowUp', 'up', end],
      [2, 'ArrowLeft', 'left', end],
    ] as const) {
      act(() => caret(editor, from, from === 0 ? 5 : 0))
      expect(arrow(editor, key, side)).toBe(true)
      expect(caretBlock(editor)).toBe(1)
      expect(editor.state.selection.head).toBe(posIn(editor, 1, offset))
    }
  })

  it('leave an arrow with a rule on its way to the block to the editor', () => {
    const { editor } = mount([
      [A, 0, 'first\n\n---'],
      [B, 0, QUERY],
      [C, 0, '---\n\nlast'],
    ])

    act(() => caret(editor, 0, 5))
    expect(arrow(editor, 'ArrowDown', 'down')).toBe(false)
    act(() => {
      editor.commands.setTextSelection(
        posIn(editor, 2, 0) + editor.state.doc.child(2).child(0).nodeSize,
      )
    })
    expect(arrow(editor, 'ArrowUp', 'up')).toBe(false)
    expect(caretBlock(editor)).toBe(2)
  })

  it('leave the caret to the browser into a block drawn as text, with a modifier, a selection, or mid-line', () => {
    const { editor } = open()

    act(() => caret(editor, 1, 0))
    expect(arrow(editor, 'ArrowDown', 'down')).toBe(false)
    act(() => caret(editor, 0, 5))
    for (const init of [
      { shiftKey: true },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
    ]) {
      expect(arrow(editor, 'ArrowDown', 'down', init)).toBe(false)
    }
    expect(arrow(editor, 'ArrowDown', 'up')).toBe(false)
    expect(arrow(editor, 'PageDown', 'down')).toBe(false)
    act(() => {
      editor.commands.setTextSelection({ from: posIn(editor, 0, 1), to: posIn(editor, 0, 3) })
    })
    expect(arrow(editor, 'ArrowDown', 'down')).toBe(false)
    act(() => caret(editor, 2, 4))
    expect(arrow(editor, 'ArrowDown', 'down')).toBe(false)
    expect(caretBlock(editor)).toBe(2)
  })
})
