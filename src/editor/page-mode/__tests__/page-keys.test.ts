/**
 * Page mode's keys: depth with Tab and Shift+Tab, Shift+Tab moving out
 * as block mode's dedent does, and the keys that keep their meaning inside a
 * block's own list or code block.
 */

import { fireEvent } from '@testing-library/react'
import { type Editor, Editor as TiptapEditor } from '@tiptap/core'
import { NodeSelection, Selection as PMSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  blockId,
  caret,
  idMinter,
  openPage,
  posIn,
  press,
  type Row,
  rowsOf,
  type,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import {
  FakeTasks,
  listSource,
  mountNodeViews,
} from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { canMerge } from '@/editor/page-mode/page-block-actions'
import { hiddenBlocks, toggleFold } from '@/editor/page-mode/page-collapse'
import { pageDocContent, REMOTE_PATCH, startOf } from '@/editor/page-mode/page-document'
import {
  blockDeleteJoins,
  indentBlocks,
  isUnderEdge,
  joinBackward,
  outdentBlocks,
  pickerOpen,
  splitPageBlock,
  SURFACE,
  treeRows,
  writeAtEnd,
} from '@/editor/page-mode/page-keys'
import { PageLists } from '@/editor/page-mode/page-lists'
import { pageModeExtensions } from '@/editor/page-mode/page-mode-extensions'
import { deleteSelected } from '@/editor/table-edit'
import { announce } from '@/lib/announcer'
import type { AttachmentRow, PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'
import { LIST_STYLE_KEY } from '@/lib/list-style'
import { notify } from '@/lib/notify'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { PREFERENCES, removePreference, writePreference } from '@/lib/preferences'
import { MAX_BLOCK_DEPTH } from '@/lib/tree-utils'
import { registerFocusedCommandTarget } from '@/stores/block-command-bus'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

const A = blockId(1)
const B = blockId(2)
const C = blockId(3)
const D = blockId(4)
const E = blockId(5)
const F = blockId(6)

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
  removePreference(PREFERENCES.tabIndentsBlocks)
  removePreference(PREFERENCES.revealMarkdownSyntax)
  vi.mocked(announce).mockClear()
})

function build(rows: Row[]): Editor {
  editor = openPage(rows)
  return editor
}

describe('Tab', () => {
  it('moves a block one level in, under the block before it, with the blocks under it', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [D, 0, 'd'],
    ])
    caret(ed, 1, 0)

    press(ed, 'Tab')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 2, 'c'],
      [D, 0, 'd'],
    ])
  })

  it('leaves the first block, and a block already deeper than the one before, where they are', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
    ])
    caret(ed, 0, 0)
    press(ed, 'Tab')
    caret(ed, 1, 0)
    press(ed, 'Tab')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
    ])
  })

  it('takes no block deeper than the backend keeps', () => {
    const rows: Row[] = Array.from({ length: MAX_BLOCK_DEPTH }, (_, depth) => [
      blockId(depth + 1),
      depth,
      `b${depth}`,
    ])
    rows.push([blockId(99), MAX_BLOCK_DEPTH - 1, 'last'])
    const ed = build(rows)
    caret(ed, MAX_BLOCK_DEPTH, 0)

    press(ed, 'Tab')

    expect(rowsOf(ed.state.doc).at(-1)).toEqual([blockId(99), MAX_BLOCK_DEPTH - 1, 'last'])
  })

  it('moves every block a selection spans', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 0), to: posIn(ed, 2, 1) })

    press(ed, 'Tab')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 1, 'c'],
    ])
  })
})

describe('Shift+Tab', () => {
  it('moves a block one level out with the blocks under it', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 2, 'c'],
    ])
    caret(ed, 1, 1)

    press(ed, 'Tab', { shiftKey: true })

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
    ])
  })

  it('moves a block out to just after its parent, leaving the blocks after it under the parent, as block mode', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 2, 'c'],
      [D, 1, 'd'],
      [E, 2, 'e'],
      [F, 0, 'f'],
    ])
    caret(ed, 1, 1)

    press(ed, 'Tab', { shiftKey: true })

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [D, 1, 'd'],
      [E, 2, 'e'],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [F, 0, 'f'],
    ])
    expect(ed.state.selection.$from.index(0)).toBe(3)
    expect(ed.state.selection.$from.parentOffset).toBe(1)
  })

  it('moves the selected siblings out together, and only those under the first one’s parent', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 1, 'c'],
      [D, 1, 'd'],
      [E, 0, 'e'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 0), to: posIn(ed, 2, 1) })

    press(ed, 'Tab', { shiftKey: true })

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [D, 1, 'd'],
      [B, 0, 'b'],
      [C, 0, 'c'],
      [E, 0, 'e'],
    ])
  })

  it('stops at the first block shallower than the first one selected', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 0, 'c'],
      [D, 1, 'd'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 0), to: posIn(ed, 3, 1) })

    press(ed, 'Tab', { shiftKey: true })

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
      [D, 1, 'd'],
    ])
  })

  it('an undo puts the block back where it was', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 1, 'c'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Tab', { shiftKey: true })

    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 1, 'c'],
    ])
  })

  it('leaves a top-level block where it is', () => {
    const ed = build([[A, 0, 'a']])
    caret(ed, 0, 0)

    press(ed, 'Tab', { shiftKey: true })

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a']])
  })
})

describe('Enter', () => {
  it('at the start of a heading leaves it whole under a new empty paragraph', () => {
    const ed = build([[A, 0, '## Plans']])
    caret(ed, 0, 0)

    press(ed, 'Enter')

    const [above, below] = rowsOf(ed.state.doc)
    expect(above?.slice(1)).toEqual([0, ''])
    expect(below).toEqual([A, 0, '## Plans'])
    expect(ed.state.selection.from).toBe(posIn(ed, 1, 0))
  })

  it('on an empty block under another moves it out a level at a time, then makes another', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 2, ''],
    ])
    caret(ed, 2, 0)

    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)[2]).toEqual([C, 1, ''])
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)[2]).toEqual([C, 0, ''])
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)).toHaveLength(4)
  })

  it('on a block under another holding only spaces moves it out too', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
    ])
    ed.commands.insertContentAt({ from: posIn(ed, 1, 0), to: posIn(ed, 1, 1) }, '  ')
    caret(ed, 1, 2)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [A, 0],
      [B, 0],
    ])
  })

  it('over a selection from an empty block under another replaces it, and moves no block', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, ''],
      [C, 1, 'cd'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 0), to: posIn(ed, 2, 1) })

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc).map(([, depth, text]) => [depth, text])).toEqual([
      [0, 'a'],
      [1, ''],
      [1, 'd'],
    ])
  })

  // The caret's DOM place does not change there, so the view would leave it in the line above.
  it('at a block’s start has the view write the caret again, once the split is made', () => {
    const ed = build([[A, 0, 'ab']])
    const clear = vi.spyOn(Selection.prototype, 'removeAllRanges')
    onTestFinished(() => clear.mockRestore())
    caret(ed, 0, 1)
    clear.mockClear()
    splitPageBlock(ed.state, ed.view.dispatch, ed.view)
    expect(clear).not.toHaveBeenCalled()

    caret(ed, 1, 0)
    clear.mockClear()
    splitPageBlock(ed.state, undefined, ed.view)
    expect(clear).not.toHaveBeenCalled()
    splitPageBlock(ed.state, () => undefined, ed.view)
    expect(clear).toHaveBeenCalledOnce()
  })
})

it('a block is under an edge below a divider alone, not below text nor as the page’s first', () => {
  const ed = build([
    [A, 0, 'a'],
    [B, 0, 'b'],
    [C, 0, 'c\n\n---'],
    [D, 0, 'd'],
  ])
  const under = [0, 1, 3].map((index) => {
    caret(ed, index, 0)
    return isUnderEdge(ed.state)
  })
  expect(under).toEqual([false, false, true])
  const divided = build([
    [A, 0, '---'],
    [B, 0, 'b'],
  ])
  divided.commands.setNodeSelection(1)
  expect(isUnderEdge(divided.state)).toBe(false)
})

describe('the block Delete joins', () => {
  const at = (ed: Editor, index: number, offset: number) => {
    caret(ed, index, offset)
    return blockDeleteJoins(ed.state)
  }

  it('is the next one, from the end of a block’s text', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, ''],
      [D, 0, 'd'],
    ])
    expect(at(ed, 0, 1)).toBe(B)
    expect(at(ed, 0, 0)).toBeNull()
    // An empty block goes and leaves the next one whole.
    expect(at(ed, 2, 0)).toBeNull()
    expect(at(ed, 3, 1)).toBeNull()
  })
})

describe('the keys set for indent and dedent', () => {
  const CHORD = { ctrlKey: true, shiftKey: true }

  beforeEach(() => {
    setCustomShortcut('indentBlock', 'Ctrl + Shift + Arrow Right')
    setCustomShortcut('dedentBlock', 'Ctrl + Shift + Arrow Left')
  })

  afterEach(resetAllShortcuts)

  it('indent and outdent the block at the cursor, as block mode’s do', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 1, 0)

    expect(press(ed, 'ArrowRight', CHORD)).toBe(true)
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
    ])

    expect(press(ed, 'ArrowLeft', CHORD)).toBe(true)
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
  })

  it('with Tab indents blocks off, Tab is left to the browser and the keys set for it still indent', () => {
    writePreference(PREFERENCES.tabIndentsBlocks, false)
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 1, 0)

    expect(press(ed, 'Tab')).toBe(false)
    expect(press(ed, 'Tab', { shiftKey: true })).toBe(false)
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])

    press(ed, 'ArrowRight', CHORD)
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
    ])
  })
})

describe('the heading chords', () => {
  const heading = (level: number): [string, KeyboardEventInit] => [
    String(level),
    { ctrlKey: true, altKey: true },
  ]

  it('make the block at the cursor each heading, as block mode’s write `#` to `######`', () => {
    const ed = build([[A, 0, 'a **b**']])
    for (const level of [1, 2, 3, 4, 5, 6]) {
      caret(ed, 0, 1)
      expect(press(ed, ...heading(level))).toBe(true)
      expect(rowsOf(ed.state.doc)).toEqual([[A, 0, `${'#'.repeat(level)} a **b**`]])
    }
  })

  it('make every block the selection touches a heading, and leave a block that opens with code', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, '# b'],
      [C, 0, '```\nc\n```'],
      [D, 0, 'd'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, 2, 0) })

    press(ed, ...heading(3))

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '### a'],
      [B, 1, '### b'],
      [C, 0, '```\nc\n```'],
      [D, 0, 'd'],
    ])
  })

  it('take the signs of a quote, a callout and a list off, and keep the text selected', () => {
    const ed = build([
      [A, 0, '> a'],
      [B, 1, '> [!TIP] b'],
      [C, 0, '- c'],
      [D, 0, '1. d'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 1), to: posIn(ed, 3, 3) })

    press(ed, ...heading(3))
    const { from, to } = ed.state.selection
    expect([from, to]).toEqual([posIn(ed, 0, 0), posIn(ed, 3, 1)])

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '### a'],
      [B, 1, '### b'],
      [C, 0, '### c'],
      [D, 0, '### d'],
    ])
  })

  it('keep the words of the block after a quote, which a heading makes shorter', () => {
    const ed = build([
      [A, 0, '> a\n> b\n> c'],
      [B, 0, 'd'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 1), to: ed.state.doc.content.size - 2 })
    press(ed, ...heading(1))
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, '# d'])
  })

  it.each([
    ['> ab', 2, '# a!b'],
    ['> ab', 3, '# ab!'],
    ['- ab', 4, '# ab!'],
  ])('leave the caret where it is in the text of %s made a heading', (text, offset, typed) => {
    const ed = build([
      [A, 0, text],
      [B, 0, 'b'],
    ])
    caret(ed, 0, offset)
    press(ed, ...heading(1))
    type(ed, '!')
    expect(rowsOf(ed.state.doc)[0]).toEqual([A, 0, typed])
  })

  it('take a list block out of its list, as a heading does', () => {
    const rows: Row[] = [[A, 0, 'a']]
    const bullet: PropertyRow = {
      key: LIST_STYLE_KEY,
      value_text: 'bullet',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    }
    const lists = new PageLists({ [A]: [bullet] }, [{ id: A, depth: 0 }], () => false)
    const source = listSource(lists)
    editor = openPage(rows, idMinter(), undefined, source)
    caret(editor, 0, 0)

    press(editor, ...heading(2))

    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, '## a']])
    expect(source.setStyle.mock.calls).toEqual([[A, 'none']])
  })
})

describe('keys inside a block', () => {
  it('Enter in a list item adds an item to the same block', () => {
    const ed = build([[A, 0, '- one']])
    // Into the list item's paragraph: block, list, item, paragraph.
    ed.commands.setTextSelection(1 + 1 + 1 + 1 + 3)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '- one\n- ']])
  })

  it('Enter in a code block adds a line to it', () => {
    const ed = build([[A, 0, '```\ncode\n```']])
    caret(ed, 0, 4)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '```\ncode\n\n```']])
  })

  it('Enter in code keeps the indent of its line, and pressed on two blank ones leaves the code', () => {
    const ed = build([[A, 0, '```\n  ab\n```']])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '```\n  a\n  b\n```']])

    caret(ed, 0, 8)
    for (let i = 0; i < 3; i++) press(ed, 'Enter')
    expect(rowsOf(ed.state.doc).map(([, , text]) => text)).toEqual(['```\n  a\n  b\n```', ''])
  })

  it('Tab in a code block indents its line by two spaces, Shift+Tab takes them off, and the block stays put', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, '```\ncode\n```'],
    ])
    caret(ed, 1, 0)

    press(ed, 'Tab')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, '```\n  code\n```'],
    ])
    press(ed, 'Tab', { shiftKey: true })
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, '```\ncode\n```'])

    writePreference(PREFERENCES.tabIndentsBlocks, false)
    expect(press(ed, 'Tab')).toBe(false)
    expect(press(ed, 'Tab', { shiftKey: true })).toBe(false)
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, '```\ncode\n```'])
  })

  it('Tab over a code block and the block after it indents the blocks', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, '```\ncode\n```'],
      [C, 0, 'c'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 1), to: posIn(ed, 2, 1) })

    press(ed, 'Tab')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, '```\ncode\n```'],
      [C, 1, 'c'],
    ])
  })

  it('Backspace at the start of a block’s second paragraph joins it within the block', () => {
    const ed = build([[A, 0, 'one\n\ntwo']])
    // Past the first paragraph: block, paragraph `one`, then into the second.
    ed.commands.setTextSelection(1 + 5 + 1)

    press(ed, 'Backspace')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'onetwo']])
  })
})

describe('a key on a chip in the text', () => {
  it('is the chip’s: Tab and Shift+Tab move no block, which they do from the text', () => {
    const rows: Row[] = [
      [A, 0, 'a'],
      [B, 0, `b #[${F}]`],
      [C, 1, 'c'],
      [D, 1, 'd'],
    ]
    const mounted = mountNodeViews(rows)
    editor = mounted.editor
    try {
      caret(mounted.editor, 3, 0)
      const chip = mounted.container.querySelector<HTMLElement>('[data-testid="tag-ref-chip"]')
      chip?.focus()
      expect(document.activeElement).toBe(chip)

      fireEvent.keyDown(chip as HTMLElement, { key: 'Tab' })
      expect(rowsOf(mounted.editor.state.doc)).toEqual(rows)
      fireEvent.keyDown(chip as HTMLElement, { key: 'Tab', shiftKey: true })
      expect(rowsOf(mounted.editor.state.doc)).toEqual(rows)

      mounted.editor.view.focus()
      fireEvent.keyDown(mounted.editor.view.dom, { key: 'Tab' })
      expect(rowsOf(mounted.editor.state.doc)[3]).toEqual([D, 2, 'd'])
    } finally {
      mounted.unmount()
    }
  })
})

describe('a caret the DOM moved since ProseMirror last read it', () => {
  /** `two` with ProseMirror's caret at its end and the DOM's after the `t`, as right after a caret key. */
  function caretMovedInTheDom(): Editor {
    const ed = build([[A, 0, 'two']])
    document.body.append(ed.options.element as HTMLElement)
    ed.view.dom.focus()
    caret(ed, 0, 3)
    const { node, offset } = ed.view.domAtPos(posIn(ed, 0, 1))
    // jsdom sends `selectionchange` inside `collapse`; a browser sends it a task later.
    const hold = (event: Event) => event.stopImmediatePropagation()
    window.addEventListener('selectionchange', hold, true)
    document.getSelection()?.collapse(node, offset)
    window.removeEventListener('selectionchange', hold, true)
    return ed
  }

  afterEach(() => {
    ;(editor?.options.element as HTMLElement | undefined)?.remove()
  })

  it('Enter splits at the DOM caret', () => {
    const ed = caretMovedInTheDom()

    fireEvent.keyDown(ed.view.dom, { key: 'Enter' })

    expect(rowsOf(ed.state.doc).map(([, , text]) => text)).toEqual(['t', 'wo'])
  })

  it('a key of an IME composition leaves the DOM caret unread', () => {
    const ed = caretMovedInTheDom()

    fireEvent.keyDown(ed.view.dom, { key: 'Process', keyCode: 229 })

    expect(ed.state.selection.from).toBe(posIn(ed, 0, 3))
  })
})

/** `rows` with the page's first block, `A`, collapsed and the caret out of what it hides. */
function collapsedFirst(rows: Row[]): Editor {
  const ed = build(rows)
  caret(ed, 0, 0)
  toggleFold(A)(ed.state, ed.view.dispatch)
  return ed
}

const UNDER_A: Row[] = [
  [A, 0, 'ab'],
  [B, 1, 'b'],
  [C, 0, 'cd'],
  [D, 1, 'd'],
]

describe('Enter splitting a block', () => {
  it('in the middle of a heading makes the rest a heading block of its own', () => {
    const ed = build([[A, 0, '# heading']])
    caret(ed, 0, 3)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '# hea'],
      [idMinter()(), 0, '# ding'],
    ])
  })

  it('after a typed fence makes the block code, and Ctrl+Z gives the fence back', () => {
    const ed = build([[A, 0, '\\`\\`\\`js']])
    caret(ed, 0, 5)

    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '```js\n\n```']])
    ed.commands.undo()
    expect(ed.state.doc.textContent).toBe('```js')
  })

  it('asked without a dispatch, as a check, splits nothing', () => {
    const ed = build([[A, 0, 'ab']])
    caret(ed, 0, 1)

    expect(splitPageBlock(ed.state)).toBe(true)
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'ab']])
  })
})

const TABLE = '| x | y |\n| --- | --- |\n| 1 | 2 |'
const EQUATION = '$$\nx^2\n$$'
const IMAGE = '![pic](https://example.org/a.png)'
const texts = (ed: Editor) => rowsOf(ed.state.doc).map(([, , text]) => text)
const nodeSelected = (ed: Editor) =>
  'node' in ed.state.selection ? (ed.state.selection as NodeSelection).node.type.name : null

describe('Enter at the end of a block', () => {
  it('whose sub-lines show makes the first of them; in its middle, or with them collapsed, a block beside it', () => {
    const rows: Row[] = [
      [A, 0, 'parent'],
      [B, 1, 'child'],
      [C, 0, 'next'],
    ]
    const shape = (ed: Editor) => rowsOf(ed.state.doc).map(([, depth, text]) => [depth, text])
    let ed = build(rows)
    caret(ed, 0, 'parent'.length)
    press(ed, 'Enter')
    expect(shape(ed)).toEqual([
      [0, 'parent'],
      [1, ''],
      [1, 'child'],
      [0, 'next'],
    ])
    expect(ed.state.selection.$from.index(0)).toBe(1)
    ed.destroy()

    ed = build(rows)
    caret(ed, 0, 3)
    press(ed, 'Enter')
    expect(shape(ed).slice(0, 3)).toEqual([
      [0, 'par'],
      [0, 'ent'],
      [1, 'child'],
    ])
    ed.destroy()

    ed = build(rows)
    toggleFold(A)(ed.state, ed.view.dispatch)
    caret(ed, 0, 'parent'.length)
    press(ed, 'Enter')
    expect(shape(ed)).toEqual([
      [0, 'parent'],
      [1, 'child'],
      [0, ''],
      [0, 'next'],
    ])
  })

  it('at the end of its first paragraph of two keeps the depth of the rest', () => {
    const ed = build([
      [A, 0, 'one\n\ntwo'],
      [B, 1, 'child'],
    ])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)[1]?.[1]).toBe(0)
  })

  it('leaves a quote from its empty last line for a block of its own, and no other line of it', () => {
    const ed = build([
      [A, 0, 'top'],
      [B, 1, '> said'],
      [C, 0, 'next'],
    ])
    ed.commands.setTextSelection(posIn(ed, 1, 1 + 'said'.length))
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)).toHaveLength(3)
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc).map(([, depth, text]) => [depth, text])).toEqual([
      [0, 'top'],
      [1, '> said'],
      [1, ''],
      [0, 'next'],
    ])
    expect(ed.state.selection.$from.index(0)).toBe(2)
  })

  it.each([
    ['> a\n>\n> b\n\nafter', 'a quote with text after it in the block'],
    ['> only', 'a quote of one line, once empty'],
  ])('keeps %j in its block: %s', (markdown) => {
    const ed = build([[A, 0, markdown]])
    const quote = ed.state.doc.child(0).child(0)
    const end = quote.nodeSize - 1
    ed.commands.setTextSelection(end)
    ed.view.dispatch(ed.state.tr.delete(end - (quote.lastChild?.content.size ?? 0), end))
    expect(ed.state.selection.$from.parent.childCount).toBe(0)
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)).toHaveLength(1)
  })

  it('keeps the text of the line it is pressed in: a quote’s last, one of three pieces, and one selected from', () => {
    const cells = build([[A, 0, '| x | y |\n| --- | --- |\n| 1 | |']])
    cells.commands.setTextSelection(cells.state.doc.content.size - 5)
    expect(cells.state.selection.$from.parent.childCount).toBe(0)
    const table = cells.state.doc
    press(cells, 'Enter')
    expect(rowsOf(cells.state.doc)).toHaveLength(1)
    expect(cells.state.doc.textContent).toBe(table.textContent)
    expect(cells.state.doc.child(0).child(0).lastChild?.childCount).toBe(2)
    expect(cells.state.doc.child(0).childCount).toBe(1)
    cells.destroy()

    const quoted = build([[A, 0, '> a\n>\n> said']])
    quoted.commands.setTextSelection(quoted.state.doc.content.size - 3)
    press(quoted, 'Enter')
    type(quoted, 'more')
    expect(texts(quoted)).toEqual(['> a\n> \n> said\n> \n> more'])
    quoted.destroy()

    const marked = build([[A, 0, 'an **old** line']])
    caret(marked, 0, 'an old li'.length)
    press(marked, 'Enter')
    expect(texts(marked)).toEqual(['an **old** li', 'ne'])
    marked.destroy()

    const middle = build([[A, 0, '> a\n>\n>\n>\n> b']])
    middle.commands.setTextSelection(6)
    expect(middle.state.selection.$from.parent.childCount).toBe(0)
    press(middle, 'Enter')
    expect(rowsOf(middle.state.doc)).toHaveLength(1)
    middle.destroy()

    const code = build([
      [A, 0, '```js\na\n\n\n```'],
      [B, 0, 'next'],
    ])
    code.commands.setTextSelection({ from: posIn(code, 0, 3), to: posIn(code, 1, 2) })
    press(code, 'Enter')
    expect(code.state.doc.textContent).toBe('a\n\nxt')
  })

  it('leaves a code block after two blank lines for a block of its own, without them', () => {
    const ed = build([
      [A, 0, '```js\nlet a\n```'],
      [B, 0, 'next'],
    ])
    caret(ed, 0, 'let a'.length)
    press(ed, 'Enter')
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)).toHaveLength(2)
    press(ed, 'Enter')
    expect(texts(ed)).toEqual(['```js\nlet a\n```', '', 'next'])
    expect(ed.state.selection.$from.index(0)).toBe(1)
  })

  it.each([
    ['before them', 'a\n\n', 1],
    ['at the end of a line under them', 'a\n\nb', 4],
  ])('stays in code with two blank lines whose caret is %s', (_, code, at) => {
    const ed = build([[A, 0, `\`\`\`js\n${code}\n\`\`\``]])
    caret(ed, 0, at)
    press(ed, 'Enter')
    expect(rowsOf(ed.state.doc)).toHaveLength(1)
  })
})

describe('a selected divider or image', () => {
  const at = (ed: Editor, name: string): number => {
    let found = -1
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === name) found = pos
    })
    return found
  }
  const select = (ed: Editor, name: string) =>
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, at(ed, name))))

  it('not a selected chip: a letter takes its place, Enter splits there, and Down in a last cell stays', () => {
    const chip = `#[${C}]`
    const ed = build([[A, 0, `one ${chip} two`]])
    select(ed, 'tag_ref')
    type(ed, 'x')
    expect(texts(ed)).toEqual(['one x two'])
    ed.destroy()

    const split = build([[A, 0, `one ${chip} two`]])
    select(split, 'tag_ref')
    press(split, 'Enter')
    expect(texts(split)).toEqual(['one ', ' two'])
    split.destroy()

    const cell = build([[A, 0, `| x |\n| --- |\n| ${chip} |`]])
    select(cell, 'tag_ref')
    press(cell, 'ArrowDown')
    expect(rowsOf(cell.state.doc)).toHaveLength(1)
  })

  it.each([
    ['horizontalRule', '---'],
    ['image', IMAGE],
  ])('%s: Enter, or a letter, starts a line under it', (name, markdown) => {
    const ed = build([
      [A, 0, markdown],
      [B, 1, 'child'],
    ])
    select(ed, name)
    expect(press(ed, 'Enter')).toBe(true)
    expect(rowsOf(ed.state.doc)[1]?.slice(1)).toEqual([1, ''])
    type(ed, 'one')
    select(ed, name)
    type(ed, 'two')
    expect(texts(ed)).toEqual([markdown, 'two', 'one', 'child'])
  })

  it('an equation keeps its own keys: a letter writes nowhere', () => {
    const ed = build([[A, 0, EQUATION]])
    select(ed, 'math_block')
    type(ed, 'x')
    expect(splitPageBlock(ed.state, ed.view.dispatch)).toBe(false)
    expect(texts(ed)).toEqual([EQUATION])
  })

  it('asked without a dispatch, as a check, the keys around it change nothing', () => {
    const ed = build([
      [A, 0, '---'],
      [B, 0, '> a\n>\n> b'],
    ])
    const last = ed.state.doc.content.size - 3
    ed.view.dispatch(ed.state.tr.delete(last - 1, last))
    ed.commands.setTextSelection(last - 1)
    expect(splitPageBlock(ed.state)).toBe(true)
    select(ed, 'horizontalRule')
    expect(splitPageBlock(ed.state)).toBe(true)
    expect(writeAtEnd(ed.state)).toBe(true)
    expect(rowsOf(ed.state.doc)).toHaveLength(2)
    ed.destroy()

    const under = build([
      [A, 0, '---'],
      [B, 0, 'b'],
    ])
    caret(under, 1, 0)
    expect(joinBackward(under.state)).toBe(true)
    expect(nodeSelected(under)).toBeNull()
  })
})

describe('Down at the end of a page', () => {
  const down = (ed: Editor, lastLine = true) => {
    vi.spyOn(ed.view, 'endOfTextblock').mockImplementation((way) => way === 'down' && lastLine)
    return press(ed, 'ArrowDown')
  }
  const inCell = (ed: Editor, text: string): number => {
    let found = -1
    ed.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === text) found = pos
    })
    return found
  }

  it('that ends in a table writes on under it from the last row alone', () => {
    const ed = build([
      [A, 0, 'above'],
      [B, 1, TABLE],
    ])
    const doc = ed.state.doc
    ed.commands.setTextSelection(inCell(ed, 'x'))
    down(ed)
    expect(ed.state.selection.from).toBe(inCell(ed, '1'))
    ed.commands.setTextSelection(inCell(ed, '1'))
    expect(down(ed, false)).toBe(false)
    ed.commands.setTextSelection({ from: inCell(ed, '1'), to: inCell(ed, '1') + 1 })
    down(ed)
    expect(ed.state.doc).toBe(doc)

    ed.commands.setTextSelection(inCell(ed, '1'))
    expect(down(ed)).toBe(true)
    type(ed, 'below')
    expect(rowsOf(ed.state.doc).map(([, depth, text]) => [depth, text])).toEqual([
      [0, 'above'],
      [1, TABLE],
      [0, 'below'],
    ])
  })

  it.each([
    ['---', 'horizontalRule'],
    [EQUATION, 'math_block'],
  ])('that ends in %j, selected, writes on under it, once', (markdown, name) => {
    const ed = build([[A, 0, markdown]])
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 1)))
    expect(nodeSelected(ed)).toBe(name)
    expect(down(ed)).toBe(true)
    expect(ed.state.selection.$from.index(0)).toBe(1)
    down(ed)
    expect(texts(ed)).toEqual([markdown, ''])
  })

  it('that ends in code writes on in a block of its own', () => {
    const ed = build([[A, 0, '```js\nlet a\n```']])
    caret(ed, 0, 'let a'.length)
    expect(down(ed)).toBe(true)
    expect(texts(ed)).toEqual(['```js\nlet a\n```', ''])
  })

  it('with the whole page selected is the browser’s', () => {
    const ed = build([[A, 0, TABLE]])
    ed.commands.selectAll()
    expect(down(ed)).toBe(false)
    expect(texts(ed)).toEqual([TABLE])
  })

  it('writes in the empty line a click under the text already made', () => {
    const ed = build([
      [A, 0, TABLE],
      [B, 0, ''],
    ])
    expect(writeAtEnd(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc)).toHaveLength(2)
    expect(ed.state.selection.$from.index(0)).toBe(1)
  })

  it('is the browser’s before the last block, before the last thing in it, and in text', () => {
    const ed = build([
      [A, 0, TABLE],
      [B, 0, 'text\n\n---'],
    ])
    const doc = ed.state.doc
    ed.commands.setTextSelection(inCell(ed, '1'))
    down(ed)
    expect(ed.state.selection.from).toBe(inCell(ed, 'text'))
    ed.commands.setTextSelection(inCell(ed, 'text') + 4)
    expect(down(ed)).toBe(false)
    expect(rowsOf(ed.state.doc)).toHaveLength(2)
    expect(ed.state.doc.eq(doc)).toBe(true)
  })

  it('under a table with collapsed sub-lines writes on after them', () => {
    const ed = build([
      [A, 0, TABLE],
      [B, 1, 'hidden'],
    ])
    toggleFold(A)(ed.state, ed.view.dispatch)
    ed.commands.setTextSelection(inCell(ed, '2'))
    expect(down(ed)).toBe(true)
    expect(texts(ed)).toEqual([TABLE, 'hidden', ''])
  })
})

describe('Backspace and Delete at what holds no text', () => {
  it.each([
    ['---', 'horizontalRule'],
    [EQUATION, 'math_block'],
    [`pic ${IMAGE}`, 'image'],
  ])('%j is selected, by Backspace under it and by Delete above it', (markdown, name) => {
    const rows: Row[] = [
      [A, 0, 'above'],
      [B, 0, name === 'image' ? `${IMAGE} pic` : markdown],
      [C, 0, 'mid'],
      [D, 0, markdown],
      [E, 0, 'under'],
    ]
    const ed = build(rows)
    caret(ed, 4, 0)
    expect(press(ed, 'Backspace')).toBe(true)
    expect([nodeSelected(ed), ed.state.selection.$from.index(0)]).toEqual([name, 3])
    caret(ed, 0, 'above'.length)
    expect(press(ed, 'Delete')).toBe(true)
    expect([nodeSelected(ed), ed.state.selection.$from.index(0)]).toEqual([name, 1])
    expect(rowsOf(ed.state.doc)).toEqual(rows)
  })

  it('a table is gone into: its last cell’s end by Backspace, its first’s start by Delete', () => {
    const ed = build([
      [A, 0, 'above'],
      [B, 0, TABLE],
      [C, 0, 'under'],
    ])
    caret(ed, 2, 0)
    press(ed, 'Backspace')
    type(ed, '!')
    caret(ed, 0, 'above'.length)
    press(ed, 'Delete')
    type(ed, '?')
    expect(texts(ed)).toEqual(['above', '| ?x | y |\n| --- | --- |\n| 1 | 2! |', 'under'])
  })

  it('takes an empty line with it, but not one with sub-lines', () => {
    const ed = build([
      [A, 0, '---'],
      [B, 0, ''],
      [C, 0, '---'],
      [D, 0, ''],
      [E, 1, 'child'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    expect([nodeSelected(ed), ed.state.selection.$from.index(0)]).toEqual(['horizontalRule', 0])
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, C, D, E])
    caret(ed, 2, 0)
    press(ed, 'Backspace')
    expect(nodeSelected(ed)).toBe('horizontalRule')
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, C, D, E])
  })

  it('leaves an empty line that has more under it in its block', () => {
    const ed = build([
      [A, 0, '---'],
      [B, 0, '> q\n\nmore'],
    ])
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 1, 1), posIn(ed, 1, 2)))
    ed.commands.setTextSelection(posIn(ed, 1, 1))
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc)).toHaveLength(2)
  })

  it('with Alt held too on a Mac, as with the keys that delete a word', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    __resetPlatformCacheForTests()
    onTestFinished(() => {
      vi.restoreAllMocks()
      __resetPlatformCacheForTests()
    })
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace', { altKey: true })
    press(ed, 'Delete', { altKey: true })
    caret(ed, 0, 2)
    press(ed, 'Delete', { altKey: true })
    expect(texts(ed)).toEqual(['abc'])
  })

  it('past what a collapsed block hides, Delete selects the divider after it', () => {
    const ed = build([
      [A, 0, 'top'],
      [B, 1, 'hidden'],
      [C, 0, '---'],
    ])
    toggleFold(A)(ed.state, ed.view.dispatch)
    caret(ed, 0, 3)
    press(ed, 'Delete')
    expect([nodeSelected(ed), ed.state.selection.$from.index(0)]).toEqual(['horizontalRule', 2])
  })
})

const FILE: AttachmentRow = {
  id: 'FILE',
  block_id: '',
  filename: 'rent.pdf',
  mime_type: 'application/pdf',
  size_bytes: 1,
  fs_path: 'attachments/FILE',
  created_at: 0,
}

/** What a line can carry besides its text, each put on block `id`. */
const CARRIED: [string, (tasks: FakeTasks, id: string) => void][] = [
  ['a due date', (tasks, id) => tasks.setBlock(id, { due_date: '2027-01-15' })],
  ['a scheduled date', (tasks, id) => tasks.setBlock(id, { scheduled_date: '2027-01-15' })],
  ['a priority', (tasks, id) => tasks.setBlock(id, { priority: '1' })],
  ['a property', (tasks, id) => tasks.setProperties(id, [{ key: 'who', value: 'Ann' }])],
  ['a tag', (tasks, id) => tasks.tags.set(id, ['TAG'])],
  [
    'a file',
    (tasks, id) => {
      const file = { ...FILE, block_id: id }
      const held = [B, C].map((other) => [other, tasks.attachments.of(other)])
      tasks.attachments.take({ ...Object.fromEntries(held), [id]: [file] })
    },
  ],
  ['a link from another page', (tasks, id) => tasks.refCounts.set(id, 1)],
]

describe('Backspace and Delete between an empty line and the one under it', () => {
  const tasks = () => new FakeTasks()
  function buildWith(rows: Row[], held: FakeTasks) {
    const lists = new PageLists(
      {},
      rows.map(([id, depth]) => ({ id, depth })),
      (id) => held.blocks.get(id)?.todo_state != null,
    )
    const source = listSource(lists)
    editor = openPage(rows, idMinter(), undefined, source, held)
    return Object.assign(editor, { setStyle: source.setStyle })
  }
  /** The two ways to join the line at `index` to the empty one above it. */
  const WAYS = [
    ['Backspace', (ed: Editor, index: number) => caret(ed, index, 0)],
    ['Delete', (ed: Editor, index: number) => caret(ed, index - 1, 0)],
  ] as const
  const ROWS: Row[] = [
    [A, 0, 'a'],
    [B, 0, ''],
    [C, 0, 'c'],
    [D, 1, 'd'],
  ]
  const EACH = WAYS.flatMap(([key, put]) =>
    CARRIED.map(([what, give]) => ({ key, put, what, give })),
  )

  it.each(EACH)('$key keeps the line that has $what', ({ key, put, give }) => {
    const held = tasks()
    give(held, B)
    const ed = buildWith(ROWS, held)
    put(ed, 2)
    press(ed, key)
    type(ed, '!')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, '!c'],
      [D, 1, 'd'],
    ])
  })

  it.each(EACH)('$key keeps both where each has $what', ({ key, put, give }) => {
    const held = tasks()
    give(held, B)
    give(held, C)
    const ed = buildWith(ROWS, held)
    put(ed, 2)
    press(ed, key)
    expect(rowsOf(ed.state.doc)).toEqual(ROWS)
    // The caret is in the empty line.
    expect(ed.state.selection.$from.index(0)).toBe(1)
    expect(canMerge(ed.state, C)).toBe(false)
  })

  it.each(WAYS)('%s takes away the line that has nothing, whole sub-tree kept', (key, put) => {
    const held = tasks()
    held.setBlock(C, { due_date: '2027-01-15' })
    // What is left of a checkbox taken off.
    held.setProperties(B, [{ key: 'created_at', value: '2027-01-01', kind: 'date' }])
    const ed = buildWith(
      [
        [A, 0, 'a'],
        [B, 0, ''],
        [C, 1, 'c'],
        [D, 2, 'd'],
        [E, 2, 'e'],
        [F, 1, 'f'],
      ],
      held,
    )
    put(ed, 2)
    press(ed, key)
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [C, 0, 'c'],
      [D, 1, 'd'],
      [E, 1, 'e'],
      [F, 1, 'f'],
    ])
    expect(ed.state.selection.from).toBe(posIn(ed, 1, 0))
    ed.commands.undo()
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, B, C, D, E, F])
  })

  it.each(WAYS)('%s keeps a line this page links to', (key, put) => {
    const ed = buildWith([...ROWS, [E, 0, `see ((${B}))`]], tasks())
    put(ed, 2)
    press(ed, key)
    expect(rowsOf(ed.state.doc).slice(1, 3)).toEqual([
      [B, 0, 'c'],
      [D, 1, 'd'],
    ])
  })

  it.each(WAYS)('%s keeps a line a query on this page names', (key, put) => {
    const ed = buildWith([...ROWS, [E, 0, `{{query parent:${B}}}`]], tasks())
    put(ed, 2)
    press(ed, key)
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, 'c'])
  })

  it.each(WAYS)('%s under an empty task joins its text to the checkbox', (key, put) => {
    const held = tasks()
    held.setBlock(B, { todo_state: 'TODO' })
    const ed = buildWith(ROWS, held)
    put(ed, 2)
    press(ed, key)
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, 'c'])
  })

  it.each(WAYS)('%s under an empty list line joins its text to the marker', (key, put) => {
    const ed = buildWith(ROWS, tasks())
    ed.setStyle(B, 'bullet')
    put(ed, 2)
    press(ed, key)
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, 'c'])
  })

  it.each(WAYS)('%s under an empty task leaves a dated line as it is', (key, put) => {
    const held = tasks()
    held.setBlock(B, { todo_state: 'TODO' })
    held.setBlock(C, { due_date: '2027-01-15' })
    const ed = buildWith(ROWS, held)
    put(ed, 2)
    press(ed, key)
    expect(rowsOf(ed.state.doc)[1]).toEqual([C, 0, 'c'])
  })

  it('Delete on an empty task keeps a done one under it', () => {
    const held = tasks()
    held.setBlock(B, { todo_state: 'TODO' })
    held.setBlock(C, { todo_state: 'DONE' })
    const ed = buildWith(ROWS, held)
    caret(ed, 1, 0)
    press(ed, 'Delete')
    expect(rowsOf(ed.state.doc)[1]).toEqual([C, 0, 'c'])
    expect(held.setTask).not.toHaveBeenCalled()
  })

  it('Delete on an empty dated line takes the checkbox off the task under it, then joins it', () => {
    const held = tasks()
    held.setBlock(B, { due_date: '2027-01-15' })
    held.setBlock(C, { todo_state: 'TODO' })
    const ed = buildWith(ROWS, held)
    caret(ed, 1, 0)
    press(ed, 'Delete')
    expect(held.setTask).toHaveBeenCalledWith(C, null)
    expect(rowsOf(ed.state.doc)).toEqual(ROWS)
    press(ed, 'Delete')
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, 'c'])
  })

  it('Delete on an empty dated line goes to a divider and leaves the line', () => {
    const held = tasks()
    held.setBlock(B, { due_date: '2027-01-15' })
    const rows: Row[] = [
      [A, 0, 'a'],
      [B, 0, ''],
      [C, 0, '---'],
    ]
    const ed = buildWith(rows, held)
    caret(ed, 1, 0)
    press(ed, 'Delete')
    expect(rowsOf(ed.state.doc)).toEqual(rows)
    expect(ed.state.selection.$from.index(0)).toBe(2)
  })

  it('Backspace after what a folded empty line hides keeps a dated line', () => {
    const held = tasks()
    held.setBlock(D, { due_date: '2027-01-15' })
    const rows: Row[] = [
      [A, 0, 'a'],
      [B, 0, ''],
      [C, 1, 'hidden'],
      [D, 0, 'd'],
    ]
    const ed = buildWith(rows, held)
    toggleFold(B)(ed.state, ed.view.dispatch)
    caret(ed, 3, 0)
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc)).toEqual(rows)
    held.setBlock(D, { due_date: null })
    caret(ed, 3, 0)
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'd'],
      [C, 1, 'hidden'],
    ])
  })

  it('Delete on a folded empty line takes the checkbox off the task after what it hides first', () => {
    const held = tasks()
    held.setBlock(D, { todo_state: 'TODO' })
    const rows: Row[] = [
      [A, 0, 'a'],
      [B, 0, ''],
      [C, 1, 'hidden'],
      [D, 0, 'd'],
    ]
    const ed = buildWith(rows, held)
    toggleFold(B)(ed.state, ed.view.dispatch)
    caret(ed, 1, 0)
    press(ed, 'Delete')
    expect(held.setTask).toHaveBeenCalledWith(D, null)
    expect(rowsOf(ed.state.doc)).toEqual(rows)
  })

  it.each(['> one', '- one', '> - one'])(
    'Delete at the end of %j takes the checkbox off the task under it, then joins it',
    (text) => {
      const held = tasks()
      held.setBlock(B, { todo_state: 'TODO' })
      const ed = buildWith(
        [
          [A, 0, text],
          [B, 0, 'b'],
        ],
        held,
      )
      const end = PMSelection.findFrom(ed.state.doc.resolve(startOf(ed.state.doc, 1)), -1)
      ed.view.dispatch(ed.state.tr.setSelection(end as PMSelection))
      press(ed, 'Delete')
      expect(held.setTask).toHaveBeenCalledExactlyOnceWith(B, null)
      expect(rowsOf(ed.state.doc)).toHaveLength(2)
      press(ed, 'Delete')
      expect(rowsOf(ed.state.doc)).toEqual([[A, 0, `${text}b`]])
    },
  )

  it.each(['> one\n> \n> two', '- one\n- two', '| h |\n| --- |\n| x |'])(
    'Delete inside %j leaves the task under it one',
    (text) => {
      const held = tasks()
      held.setBlock(B, { todo_state: 'TODO' })
      const ed = buildWith(
        [
          [A, 0, text],
          [B, 0, 'b'],
        ],
        held,
      )
      const first = PMSelection.atStart(ed.state.doc)
      ed.commands.setTextSelection(first.$from.end())
      press(ed, 'Delete')
      expect(held.setTask).not.toHaveBeenCalled()
      expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, 'b'])
    },
  )

  type Given = (held: FakeTasks, id: string) => void
  const nothing: Given = () => {}
  const dated: Given = (held, id) => held.setBlock(id, { due_date: '2027-01-15' })
  const checkbox: Given = (held, id) => held.setBlock(id, { todo_state: 'TODO' })

  // `left` is what stands of the line and the block, once `!` is typed at the caret.
  const FRAMED: { line: string; has: Given; text: string; under: Given; left: Row[] }[] = [
    // Only the text is to be the line's heading, quote or callout.
    { line: '## ', has: nothing, text: 'c', under: nothing, left: [[C, 0, '## !c']] },
    { line: '> ', has: nothing, text: 'c', under: nothing, left: [[C, 0, '> !c']] },
    { line: '> [!NOTE]', has: nothing, text: 'c', under: nothing, left: [[C, 0, '> [!NOTE] !c']] },
    // A heading, a quote or code with no text is as empty as a blank line, so it goes.
    { line: '## ', has: nothing, text: 'c', under: dated, left: [[C, 0, '!c']] },
    { line: '> ', has: nothing, text: 'c', under: dated, left: [[C, 0, '!c']] },
    { line: '```\n```', has: nothing, text: 'c', under: dated, left: [[C, 0, '!c']] },
    { line: '  ', has: nothing, text: 'c', under: dated, left: [[C, 0, '!c']] },
    // A chip is content.
    { line: `#[${F}]`, has: nothing, text: 'c', under: nothing, left: [[B, 0, `#[${F}]!c`]] },
    // What the line has stays, and so does its heading, quote or callout.
    { line: '## ', has: dated, text: 'c', under: nothing, left: [[B, 0, '## !c']] },
    { line: '> ', has: dated, text: 'c', under: nothing, left: [[B, 0, '> !c']] },
    { line: '> ', has: dated, text: 'c\n\nd', under: nothing, left: [[B, 0, '> !c\nd']] },
    { line: '> [!NOTE]', has: dated, text: 'c', under: nothing, left: [[B, 0, '> [!NOTE] !c']] },
    { line: '## ', has: dated, text: '- one', under: nothing, left: [[B, 0, '- !one']] },
    // Neither may lose what it has, a callout's title among it.
    {
      line: '## ',
      has: dated,
      text: 'c',
      under: dated,
      left: [
        [B, 0, '## !'],
        [C, 0, 'c'],
      ],
    },
    {
      line: '> [!NOTE]',
      has: dated,
      text: 'c',
      under: dated,
      left: [
        [B, 0, '> [!NOTE] !'],
        [C, 0, 'c'],
      ],
    },
    {
      line: '> [!NOTE]',
      has: checkbox,
      text: 'c',
      under: dated,
      left: [
        [B, 0, '> [!NOTE] !'],
        [C, 0, 'c'],
      ],
    },
  ]
  /** Where Backspace takes the block's own heading or checkbox off first. */
  const FRAMED_BELOW: typeof FRAMED = [
    { line: '> ', has: dated, text: '# c', under: nothing, left: [[B, 0, '# !c']] },
    { line: '## ', has: nothing, text: 'c', under: checkbox, left: [[C, 0, '!c']] },
    { line: '> ', has: nothing, text: 'c', under: checkbox, left: [[C, 0, '!c']] },
  ]
  describe.each(WAYS)('%s', (key) => {
    const rows = key === 'Delete' ? [...FRAMED, ...FRAMED_BELOW] : FRAMED
    it.each(rows)('between $line and $text leaves $left', ({ line, has, text, under, left }) => {
      const held = tasks()
      has(held, B)
      under(held, C)
      const ed = buildWith(
        [
          [A, 0, 'a'],
          [B, 0, line],
          [C, 0, text],
        ],
        held,
      )
      const { doc, tr } = ed.state
      const between = doc.resolve(startOf(doc, 2))
      const at = PMSelection.findFrom(between, key === 'Backspace' ? 1 : -1, true) as PMSelection
      ed.view.dispatch(tr.setSelection(at))
      press(ed, key)
      type(ed, '!')
      expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a'], ...left])
      expect(held.setTask).not.toHaveBeenCalled()
    })
  })

  it.each(
    WAYS.flatMap(([key]) => ['```\n\n\n```', '```\n  \n```'].map((code) => [key, code] as const)),
  )('%s beside code with only room made in it, %j, leaves the code', (key, code) => {
    const ed = buildWith(
      [
        [A, 0, 'a'],
        [B, 0, code],
        [C, 0, 'c'],
      ],
      tasks(),
    )
    const { doc, tr } = ed.state
    const between = doc.resolve(startOf(doc, 2))
    const at = PMSelection.findFrom(between, key === 'Backspace' ? 1 : -1, true) as PMSelection
    ed.view.dispatch(tr.setSelection(at))
    press(ed, key)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toContain(B)
    expect(ed.state.doc.child(1).child(0).type.name).toBe('codeBlock')
  })

  it.each(WAYS)('%s takes away a line with only a line break in it', (key) => {
    const held = tasks()
    dated(held, C)
    const ed = buildWith(ROWS, held)
    caret(ed, 1, 0)
    ed.commands.setHardBreak()
    caret(ed, key === 'Backspace' ? 2 : 1, key === 'Backspace' ? 0 : 1)
    press(ed, key)
    expect(rowsOf(ed.state.doc).slice(0, 2)).toEqual([
      [A, 0, 'a'],
      [C, 0, 'c'],
    ])
  })

  it.each(WAYS)(
    '%s brings what is under a block along to the level of the line kept',
    (key, put) => {
      const held = tasks()
      dated(held, B)
      const ed = buildWith(
        [
          [A, 0, 'a'],
          [B, 0, ''],
          [C, 1, 'c'],
          [D, 2, 'd'],
          [E, 2, 'e'],
        ],
        held,
      )
      put(ed, 2)
      press(ed, key)
      expect(rowsOf(ed.state.doc).slice(1)).toEqual([
        [B, 0, 'c'],
        [D, 1, 'd'],
        [E, 1, 'e'],
      ])
    },
  )

  it.each([
    ['goes', nothing],
    ['stays', dated],
  ])('an undo leaves alone the depth a peer gave a sub-line since, where the line %s', (_, has) => {
    const held = tasks()
    has(held, B)
    const ed = buildWith(ROWS, held)
    caret(ed, 2, 0)
    press(ed, 'Backspace')
    ed.view.dispatch(
      ed.state.tr
        .setNodeAttribute(startOf(ed.state.doc, 2), 'depth', 0)
        .setMeta('addToHistory', false)
        .setMeta(REMOTE_PATCH, true),
    )
    ed.commands.undo()
    expect(rowsOf(ed.state.doc)).toEqual([...ROWS.slice(0, 3), [D, 0, 'd']])
  })
})

describe('Backspace and Delete joining blocks', () => {
  it('Backspace at the start of code or a quote makes it plain text, and again joins it', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, '```js\nx = 1\n```'],
      [C, 0, '> quote'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    ed.commands.setTextSelection(posIn(ed, 2, 0) + 1)
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'x = 1'],
      [C, 0, 'quote'],
    ])
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, 'x = 1quote'])
  })

  it('join with Ctrl or Shift held too, which delete a word within a line', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
      [D, 0, 'd'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace', { ctrlKey: true })
    caret(ed, 1, 0)
    press(ed, 'Backspace', { shiftKey: true })
    caret(ed, 0, 3)
    press(ed, 'Delete', { ctrlKey: true })
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'abcd']])
    caret(ed, 0, 2)
    expect(press(ed, 'Backspace', { ctrlKey: true })).toBe(false)
  })

  it('at the page’s ends, Backspace at its first block’s start and Delete at its last one’s end are the browser’s', () => {
    const rows: Row[] = [
      [A, 0, 'a'],
      [B, 0, 'b'],
    ]
    const ed = build(rows)
    caret(ed, 0, 0)
    expect(press(ed, 'Backspace')).toBe(false)
    caret(ed, 1, 1)
    expect(press(ed, 'Delete')).toBe(false)

    expect(rowsOf(ed.state.doc)).toEqual(rows)
  })

  it.each([
    { line: 'a level deeper goes, and the block keeps its place', depth: 1, block: 0 },
    { line: 'beside it goes, and the block takes its place', depth: 0, block: 0 },
    { line: 'it is under goes, and the block takes its place', depth: 0, block: 1 },
  ])('Backspace under an empty line $line and its sub-lines', ({ depth, block }) => {
    const ed = build([
      [A, 0, 'a'],
      [B, depth, ''],
      [C, block, 'c'],
      [D, block + 1, 'd'],
    ])
    caret(ed, 2, 0)
    expect(joinBackward(ed.state)).toBe(true)
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [C, 0, 'c'],
      [D, 1, 'd'],
    ])
    ed.commands.undo()
    expect(rowsOf(ed.state.doc)).toHaveLength(4)
  })

  it.each([
    ['Backspace', 'b'],
    ['Backspace', ''],
    ['Delete', 'b'],
  ])(
    '%s that joins into %j, folded when the last block under it went, hides nothing',
    (key, text) => {
      const ed = build([
        [A, 0, 'a'],
        [B, 0, text],
        [C, 1, 'under it'],
        [D, 0, 'd'],
        [E, 1, 'under d'],
      ])
      toggleFold(B)(ed.state, ed.view.dispatch)
      ed.view.dispatch(ed.state.tr.delete(startOf(ed.state.doc, 2), startOf(ed.state.doc, 3)))
      if (key === 'Backspace') caret(ed, 2, 0)
      else caret(ed, 1, text.length)
      press(ed, key)
      expect(rowsOf(ed.state.doc).slice(1)).toEqual([
        [text === '' ? D : B, 0, `${text}d`],
        [E, 1, 'under d'],
      ])
      expect([...hiddenBlocks(ed.state)]).toEqual([])
    },
  )

  it('Backspace past the start of code or a quote, or over a selection in it, keeps them', () => {
    const rows: Row[] = [
      [A, 0, '```js\nx = 1\n```'],
      [B, 0, '> quote'],
    ]
    const ed = build(rows)
    for (const place of [posIn(ed, 0, 2), posIn(ed, 1, 1) + 2]) {
      ed.commands.setTextSelection(place)
      expect(press(ed, 'Backspace')).toBe(false)
      expect(rowsOf(ed.state.doc)).toEqual(rows)
    }
    ed.commands.setTextSelection({ from: posIn(ed, 1, 1), to: posIn(ed, 1, 1) + 2 })
    press(ed, 'Backspace')
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, 0, 2) })
    press(ed, 'Backspace')
    expect(texts(ed)).toEqual(['```js\n= 1\n```', '> ote'])
  })

  it('Backspace under an empty line that is collapsed, a level deeper, keeps what it hides', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, ''],
      [C, 2, 'hidden'],
      [D, 0, 'd'],
    ])
    caret(ed, 1, 0)
    toggleFold(B)(ed.state, ed.view.dispatch)
    caret(ed, 3, 0)
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc).map(([, , text]) => text)).toContain('hidden')
  })

  it('Backspace at the start of a block that opens with a list joins no text: the list goes to the block before', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, '- one'],
    ])
    // Into the item's paragraph: block, list, item, paragraph.
    ed.commands.setTextSelection(startOf(ed.state.doc, 1) + 4)

    expect(press(ed, 'Backspace')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a\n- one']])
  })

  it('an undo of Backspace’s join leaves alone the text a peer wrote in the joined block since', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    ed.view.dispatch(
      ed.state.tr
        .insertText('x', posIn(ed, 0, 2))
        .setMeta('addToHistory', false)
        .setMeta(REMOTE_PATCH, true),
    )

    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'bx'],
    ])
  })

  it('Delete at the end of a block before one that opens with a list joins the item’s text', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, '- one'],
    ])
    caret(ed, 0, 1)

    expect(press(ed, 'Delete')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'aone']])
  })

  it('Delete at the end of a table’s last cell is the browser’s, and leaves the block after it', () => {
    const rows: Row[] = [
      [A, 0, '| h |\n| --- |\n| x |'],
      [B, 0, 'b'],
    ]
    const ed = build(rows)
    const end = PMSelection.findFrom(ed.state.doc.resolve(startOf(ed.state.doc, 1)), -1, true)
    ed.view.dispatch(ed.state.tr.setSelection(end as PMSelection))
    expect(blockDeleteJoins(ed.state)).toBeNull()
    expect(press(ed, 'Delete')).toBe(false)
    expect(rowsOf(ed.state.doc)).toEqual(rows)
  })

  it('Delete in the middle of a block’s text is the browser’s, a collapsed block’s too', () => {
    const plain: Row[] = [
      [A, 0, 'ab'],
      [B, 0, 'c'],
    ]
    const ed = build(plain)
    caret(ed, 0, 1)
    expect(press(ed, 'Delete')).toBe(false)
    expect(rowsOf(ed.state.doc)).toEqual(plain)
    ed.destroy()

    const folded = collapsedFirst(UNDER_A)
    caret(folded, 0, 1)
    expect(press(folded, 'Delete')).toBe(false)
    expect(rowsOf(folded.state.doc)).toEqual(UNDER_A)
  })

  it('Delete at the end of a collapsed block’s first paragraph joins its second, not the block after', () => {
    const ed = collapsedFirst([
      [A, 0, 'ab\n\nx'],
      [B, 1, 'b'],
      [C, 0, 'cd'],
    ])
    caret(ed, 0, 2)

    press(ed, 'Delete')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'abx'],
      [B, 1, 'b'],
      [C, 0, 'cd'],
    ])
  })

  it('Delete at the end of a collapsed block before a block that opens with a list takes the list to it, as Backspace there does', () => {
    const ed = collapsedFirst([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, '- c'],
    ])
    caret(ed, 0, 2)

    expect(press(ed, 'Delete')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab\n- c'],
      [B, 1, 'b'],
    ])
  })

  it('Delete over a selection from a collapsed block’s end deletes the selection, joining nothing past it', () => {
    const ed = collapsedFirst(UNDER_A)
    ed.commands.setTextSelection({ from: posIn(ed, 0, 2), to: posIn(ed, 2, 1) })

    expect(press(ed, 'Delete')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab' + 'd'],
      [D, 1, 'd'],
    ])
  })

  it('after what a collapsed block hides, Backspace over a selection deletes it rather than joining', () => {
    const ed = collapsedFirst(UNDER_A)
    ed.commands.setTextSelection({ from: posIn(ed, 2, 0), to: posIn(ed, 2, 1) })

    expect(press(ed, 'Backspace')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, 'd'],
      [D, 1, 'd'],
    ])
  })

  it('after what a collapsed block hides, Backspace in the middle of the text is the browser’s', () => {
    const ed = collapsedFirst(UNDER_A)
    caret(ed, 2, 1)

    expect(press(ed, 'Backspace')).toBe(false)

    expect(rowsOf(ed.state.doc)).toEqual(UNDER_A)
  })

  it('after what a collapsed block hides, Backspace at the start of a block that opens with a list takes the list to the collapsed block', () => {
    const ed = collapsedFirst([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, '- c'],
      [D, 1, 'd'],
    ])
    // Into the item's paragraph: block, list, item, paragraph.
    ed.commands.setTextSelection(startOf(ed.state.doc, 2) + 4)

    expect(press(ed, 'Backspace')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab\n- c'],
      [B, 1, 'b'],
      [D, 1, 'd'],
    ])
    // At the item's start, in the collapsed block: past `ab`'s paragraph, into the list's.
    expect(ed.state.selection.from).toBe(posIn(ed, 0, 2) + 1 + 3)
  })

  it('after what a collapsed block hides, Backspace at the start of a block that opens with a heading joins its text to the collapsed block', () => {
    // Shown, the heading's `#` takes the Backspace first (`MarkdownReveal`).
    writePreference(PREFERENCES.revealMarkdownSyntax, false)
    const ed = collapsedFirst([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, '# c'],
    ])
    caret(ed, 2, 0)

    expect(press(ed, 'Backspace')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'abc'],
      [B, 1, 'b'],
    ])
    expect(ed.state.selection.from).toBe(posIn(ed, 0, 2))
  })

  it('after what a collapsed block hides, Backspace at a later paragraph’s start joins it within its block', () => {
    const ed = collapsedFirst([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, 'c\n\nx'],
    ])
    // Past block C's first paragraph, `c`, into its second.
    ed.commands.setTextSelection(startOf(ed.state.doc, 2) + 1 + 3 + 1)

    press(ed, 'Backspace')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, 'cx'],
    ])
  })
})

describe('what Tab and Shift+Tab say and do', () => {
  const said = () => vi.mocked(announce).mock.calls

  it('Tab says the block moved in, or that it could not move', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Tab')
    caret(ed, 0, 0)
    press(ed, 'Tab')

    expect(said()).toEqual([[t('announce.blockIndented')], [t('announce.moveFailed')]])
  })

  it('Shift+Tab says the block moved out, or that it could not move', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Tab', { shiftKey: true })
    caret(ed, 0, 0)
    press(ed, 'Tab', { shiftKey: true })

    expect(said()).toEqual([[t('announce.blockDedented')], [t('announce.moveFailed')]])
  })

  it('asked without a dispatch, as a check, they move nothing and say nothing', () => {
    const rows: Row[] = [
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
    ]
    const ed = build(rows)
    caret(ed, 1, 0)
    expect(indentBlocks(ed.state)).toBe(true)
    caret(ed, 2, 0)
    expect(outdentBlocks(ed.state)).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual(rows)
    expect(said()).toEqual([])
  })

  it('Tab past the deepest level says so, and a check without a dispatch does not', () => {
    const error = vi.spyOn(notify, 'error')
    try {
      const rows: Row[] = Array.from({ length: MAX_BLOCK_DEPTH }, (_, depth) => [
        blockId(depth + 1),
        depth,
        `b${depth}`,
      ])
      rows.push([blockId(99), MAX_BLOCK_DEPTH - 1, 'last'])
      const ed = build(rows)
      caret(ed, MAX_BLOCK_DEPTH, 0)

      press(ed, 'Tab')
      indentBlocks(ed.state)

      expect(error.mock.calls).toEqual([
        [t('error.maxNestingReached'), { id: 'max-nesting-reached' }],
      ])
    } finally {
      error.mockRestore()
    }
  })

  it('a block that cannot move keeps the chip selected in it', () => {
    const ed = build([
      [A, 0, `a #[${F}]`],
      [B, 0, 'b'],
    ])
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, posIn(ed, 0, 2))))
    const chip = { type: 'node', anchor: posIn(ed, 0, 2) }

    press(ed, 'Tab')
    expect(ed.state.selection.toJSON()).toEqual(chip)
    press(ed, 'Tab', { shiftKey: true })
    expect(ed.state.selection.toJSON()).toEqual(chip)
  })

  it('Shift+Tab on a block two levels in moves it under its grandparent', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 2, 'c'],
    ])
    caret(ed, 2, 0)

    press(ed, 'Tab', { shiftKey: true })

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 1, 'c'],
    ])
  })

  it('an undo of Tab leaves alone the depth a peer gave another block since', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Tab')
    ed.view.dispatch(
      ed.state.tr
        .setNodeAttribute(startOf(ed.state.doc, 2), 'depth', 1)
        .setMeta('addToHistory', false)
        .setMeta(REMOTE_PATCH, true),
    )

    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
    ])
  })
})

describe('treeRows', () => {
  it('gives a block with no shallower block above it no parent', () => {
    const ed = build([
      [A, 1, 'a'],
      [B, 0, 'b'],
    ])

    expect(treeRows(ed.state.doc)).toEqual([
      { id: A, depth: 1, parent_id: null },
      { id: B, depth: 0, parent_id: null },
    ])
  })
})

describe('the heading chords, past the selection', () => {
  const HEADING_2: KeyboardEventInit = { ctrlKey: true, altKey: true }

  it('leave the blocks before the selection as they are', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 1, 0)

    press(ed, '2', HEADING_2)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, '## b'],
    ])
  })

  it.each([
    ['the intro into the quote’s second line', [0, 2], [1, 'second', 3]],
    ['inside the quote’s first line', [1, 'quoted'], [1, ' words']],
    ['the quote to the end of the list', [1, 'words'], [2, 'two', 3]],
    ['the list back to the intro', [2, 'one', 2], [0, 1]],
  ] as const)('keep the selection: %s', (_name, from, to) => {
    const ed = build([
      [A, 0, 'intro'],
      [B, 0, '> quoted words\n> \n> second line'],
      [C, 0, '- one\n- two'],
    ])
    const place = ([block, where, past = 0]: readonly [number, number | string, number?]) => {
      if (typeof where === 'number') return posIn(ed, block, where)
      let found = -1
      ed.state.doc.descendants((node, pos) => {
        const index = node.isText ? (node.text as string).indexOf(where) : -1
        if (index >= 0) found = pos + index + past
      })
      return found
    }
    const { doc } = ed.state
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(doc, place(from), place(to))))
    const selected = () => {
      const { anchor, head } = ed.state.selection
      const [start, end] = [Math.min(anchor, head), Math.max(anchor, head)]
      return [anchor < head, ed.state.doc.textBetween(start, end, ' ').replaceAll(/\s+/g, ' ')]
    }
    const before = selected()

    press(ed, '2', HEADING_2)

    expect(rowsOf(ed.state.doc)[1]?.[2]).toMatch(/^## quoted words/)
    expect(selected()).toEqual(before)
  })

  it('over blocks that all open with code change nothing, not even the state', () => {
    const ed = build([[A, 0, '```\nc\n```']])
    caret(ed, 0, 0)
    const before = ed.state

    expect(press(ed, '2', HEADING_2)).toBe(true)

    expect(ed.state).toBe(before)
  })
})

describe('the list chords', () => {
  it('turn into a list as the toolbar’s Turn into does, and write no heading', () => {
    const ed = build([[A, 0, 'a']])
    const turned = vi.fn()
    onTestFinished(registerFocusedCommandTarget(() => A, { TURN_INTO_BLOCK: turned }))
    caret(ed, 0, 0)

    setCustomShortcut('bulletList', 'F9')
    onTestFinished(resetAllShortcuts)
    expect(press(ed, 'F9')).toBe(true)

    expect(turned).toHaveBeenCalledExactlyOnceWith(A, { type: 'bullet-list' })
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a']])
  })
})

describe('with a picker open', () => {
  it('Enter, Tab and the indent shortcut are the picker’s, and move no block', () => {
    onTestFinished(resetAllShortcuts)
    setCustomShortcut('indentBlock', 'Ctrl + Shift + Arrow Right')
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 1, 1)
    type(ed, ' [[')
    expect(pickerOpen(ed.state)).toBe(true)

    expect(press(ed, 'ArrowRight', { ctrlKey: true, shiftKey: true })).toBe(false)
    press(ed, 'Tab')
    expect(pickerOpen(ed.state)).toBe(true)
    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [A, 0],
      [B, 0],
    ])
  })
})

describe('the Turn into chord', () => {
  it('opens the slash picker on `/turn` in the caret’s block', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 1, 1)

    expect(press(ed, 'L', { ctrlKey: true, shiftKey: true })).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 0, '/turn  b'],
    ])
  })
})

describe('Alt+Enter at a page link', () => {
  it('follows it, as a click on it does', () => {
    const followed: string[] = []
    const noItems = () => Promise.resolve([])
    editor = new TiptapEditor({
      element: document.createElement('div'),
      extensions: pageModeExtensions({
        resolveTagName: (id) => id,
        resolveBlockTitle: (id) => id,
        resolveBlockStatus: () => 'active',
        resolveTagStatus: () => 'active',
        searchTags: noItems,
        searchPages: noItems,
        searchBlockRefs: noItems,
        onCreatePage: () => Promise.resolve(''),
        onCreateTag: () => Promise.resolve(''),
        onNavigate: (id) => followed.push(id),
        onTagClick: () => {},
        placeholder: '',
      }),
      content: pageDocContent([{ id: A, depth: 0, content: `a [[${F}]]` }], idMinter()),
    })
    caret(editor, 0, 2)

    expect(press(editor, 'Enter', { altKey: true })).toBe(true)

    expect(followed).toEqual([F])
  })
})

describe('Escape', () => {
  it('leaves the text for the box around it, without scrolling to it', () => {
    const ed = build([[A, 0, 'a']])
    const surface = document.createElement('div')
    surface.setAttribute(SURFACE, '')
    surface.tabIndex = -1
    surface.append(ed.options.element as HTMLElement)
    document.body.append(surface)
    const focus = vi.spyOn(surface, 'focus')
    try {
      ed.view.focus()

      expect(press(ed, 'Escape')).toBe(true)

      expect(document.activeElement).toBe(surface)
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
    } finally {
      surface.remove()
    }
  })

  it('with no box around the text, is taken all the same', () => {
    const ed = build([[A, 0, 'a']])

    expect(press(ed, 'Escape')).toBe(true)
  })

  it('on a chip in the text leaves the text too', () => {
    const mounted = mountNodeViews([[A, 0, `b #[${F}]`]])
    editor = mounted.editor
    try {
      mounted.container.setAttribute(SURFACE, '')
      mounted.container.tabIndex = -1
      const chip = mounted.container.querySelector<HTMLElement>('[data-testid="tag-ref-chip"]')
      chip?.focus()
      expect(document.activeElement).toBe(chip)

      fireEvent.keyDown(chip as HTMLElement, { key: 'Escape' })

      expect(document.activeElement).toBe(mounted.container)
    } finally {
      mounted.unmount()
    }
  })
})

describe('ArrowUp', () => {
  const underTitle = (rows: Row[]): Editor => {
    const ed = build(rows)
    const page = document.createElement('div')
    page.className = 'page-editor'
    page.append(ed.options.element as HTMLElement)
    document.body.innerHTML = '<h1><div role="textbox" tabindex="0">Garden</div></h1>'
    document.body.append(page)
    return ed
  }
  const title = () => document.querySelector('h1 [role="textbox"]')
  afterEach(() => document.body.replaceChildren())

  it.each([
    ['on the first line of the first block', 0, true, true],
    ['on a later line of it', 0, false, false],
    ['in another block', 1, true, false],
  ])('%s, goes to the title: %s', (_, index, onFirstLine, goes) => {
    const ed = underTitle([
      [A, 0, 'abc'],
      [B, 0, 'def'],
    ])
    caret(ed, index, 1)
    const edge = vi.spyOn(ed.view, 'endOfTextblock').mockImplementation(() => onFirstLine)
    expect(press(ed, 'ArrowUp')).toBe(goes)
    expect(document.activeElement === title()).toBe(goes)
    if (index === 0) expect(edge).toHaveBeenCalledWith('up')
  })

  it('keeps a selection, whose start the arrow goes to', () => {
    const ed = underTitle([[A, 0, 'abc']])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    ed.commands.selectAll()
    expect(press(ed, 'ArrowUp')).toBe(false)
  })

  it('is the editor’s own where there is no title', () => {
    const ed = build([[A, 0, 'abc']])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    caret(ed, 0, 1)
    expect(press(ed, 'ArrowUp')).toBe(false)
  })
})

describe('Shift+Down and Shift+Up with a table on the way', () => {
  const SMALL_TABLE = '| h | i |\n| --- | --- |\n| a | b |'
  const extend = (key: string) => press(editor as Editor, key, { shiftKey: true })
  /** The selection's ends, each as its block and its offset in it. */
  const ends = () => {
    const { $anchor, $head } = (editor as Editor).state.selection
    return [$anchor, $head].map((at) => [at.index(0), at.parentOffset])
  }

  it('take the table whole, from the line before and from inside it', () => {
    editor = openPage([
      [A, 0, 'above'],
      [B, 0, SMALL_TABLE],
      [C, 0, 'below'],
    ])
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    caret(editor, 0, 2)
    expect(extend('ArrowDown')).toBe(true)
    expect(ends()).toEqual([
      [0, 2],
      [2, 0],
    ])
    // In the first cell, where a drag can leave it.
    const { doc, tr } = editor.state
    editor.view.dispatch(
      tr.setSelection(TextSelection.create(doc, posIn(editor, 0, 2), startOf(doc, 1) + 5)),
    )
    expect(extend('ArrowDown')).toBe(true)
    expect(ends()[1]).toEqual([2, 0])
    caret(editor, 2, 3)
    expect(extend('ArrowUp')).toBe(true)
    expect(ends()).toEqual([
      [2, 3],
      [0, 5],
    ])
  })

  it('to the end of a table that ends the page', () => {
    editor = openPage([
      [A, 0, 'above'],
      [B, 0, SMALL_TABLE],
    ])
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    caret(editor, 0, 0)
    expect(extend('ArrowDown')).toBe(true)
    expect(editor.state.selection.$head.parent.textContent).toBe('b')
    expect(editor.state.selection.$head.parentOffset).toBe(1)
  })

  it('keep the line and its place where a table’s last cell is empty, and pass tables in a row at once', () => {
    const EMPTY_END = '| h | i |\n| --- | --- |\n| a |  |'
    editor = openPage([
      [A, 0, 'above'],
      [B, 0, EMPTY_END],
    ])
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    caret(editor, 0, 2)
    for (let times = 0; times < 2; times += 1) {
      expect(extend('ArrowDown')).toBe(true)
      expect(ends()[0]).toEqual([0, 2])
      expect(editor.state.selection.$head.parent.textContent).toBe('a')
    }

    editor.destroy()
    editor = openPage([
      [A, 0, 'above'],
      [B, 0, EMPTY_END],
      [C, 0, SMALL_TABLE],
    ])
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    caret(editor, 0, 2)
    expect(extend('ArrowDown')).toBe(true)
    expect(ends()[0]).toEqual([0, 2])
    expect(editor.state.selection.$head.parent.textContent).toBe('b')
  })

  it.each([SMALL_TABLE, '| h | i |\n| --- | --- |\n| a |  |', '| h | i |\n| --- | --- |\n|  |  |'])(
    'take all cells of a table that starts the page, from the start of the line below: %j',
    (table) => {
      editor = openPage([
        [A, 0, table],
        [B, 0, 'below'],
      ])
      vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
      caret(editor, 1, 0)
      expect(extend('ArrowUp')).toBe(true)
      const { selection } = editor.state
      expect(selection).toBeInstanceOf(CellSelection)
      expect((selection as CellSelection).isColSelection()).toBe(true)
      expect((selection as CellSelection).isRowSelection()).toBe(true)
    },
  )

  it.each([
    ['full', SMALL_TABLE],
    ['empty at its end', '| h | i |\n| --- | --- |\n| a |  |'],
    ['empty but for its headings', '| h | i |\n| --- | --- |\n|  |  |'],
  ])('and Backspace or a cut leave nothing of a table that is %s', (_, table) => {
    for (const erase of [
      (ed: Editor) => press(ed, 'Backspace'),
      (ed: Editor) => press(ed, 'Delete'),
      (ed: Editor) => ed.view.dispatch(deleteSelected(ed.state)),
    ]) {
      const ed = build([
        [A, 0, 'above'],
        [B, 0, table],
      ])
      vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
      caret(ed, 0, 2)
      extend('ArrowDown')
      erase(ed)
      expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'ab']])
      expect(ends()[1]).toEqual([0, 2])
      ed.destroy()

      const two = build([
        [A, 0, table],
        [B, 0, table],
        [C, 0, 'below'],
      ])
      vi.spyOn(two.view, 'endOfTextblock').mockReturnValue(true)
      caret(two, 2, 0)
      extend('ArrowUp')
      erase(two)
      expect(rowsOf(two.state.doc)).toEqual([
        [A, 0, ''],
        [C, 0, 'below'],
      ])
      two.destroy()
    }
  })

  it('and Backspace keep the cells left with text after the selection', () => {
    const ed = build([
      [A, 0, 'above'],
      [B, 0, SMALL_TABLE],
    ])
    const { doc, tr } = ed.state
    ed.view.dispatch(
      tr.setSelection(TextSelection.create(doc, posIn(ed, 0, 2), startOf(doc, 1) + 6)),
    )
    expect(ed.state.selection.$head.parent.textContent).toBe('h')
    press(ed, 'Backspace')
    expect(ed.state.doc.textContent).toContain('iab')
  })

  it('take two tables that start the page, from the start of the line below', () => {
    editor = openPage([
      [A, 0, SMALL_TABLE],
      [B, 0, SMALL_TABLE],
      [C, 0, 'below'],
    ])
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    caret(editor, 2, 0)
    expect(extend('ArrowUp')).toBe(true)
    const { $from, $to } = editor.state.selection
    expect([$from, $to].map((at) => [at.index(0), at.parent.textContent])).toEqual([
      [0, 'h'],
      [1, 'b'],
    ])
  })

  /** `endOfTextblock` as at the last line of a cell or paragraph (`down`), or its first (`up`). */
  const atLine = (ed: Editor, line: 'up' | 'down' | null) =>
    vi.spyOn(ed.view, 'endOfTextblock').mockImplementation((dir) => dir === line)

  it('go a line at a time within the text, and past the table from its last', () => {
    const ed = build([
      [A, 0, 'above'],
      [B, 0, SMALL_TABLE],
      [C, 0, 'below'],
    ])
    const edge = atLine(ed, null)
    for (const [index, key, line] of [
      [0, 'ArrowDown', 'down'],
      [2, 'ArrowUp', 'up'],
    ] as const) {
      edge.mockImplementation(() => false)
      caret(ed, index, 2)
      expect(extend(key)).toBe(false)
      edge.mockImplementation((dir) => dir === line)
      expect(extend(key)).toBe(true)
      expect(ends()[1]?.[0]).toBe(2 - index)
    }
  })

  it('take the table whole from its last cell, where a drag left it', () => {
    const ed = build([
      [A, 0, 'above'],
      [B, 0, SMALL_TABLE],
      [C, 0, 'below'],
    ])
    atLine(ed, 'down')
    const { doc, tr } = ed.state
    const last = PMSelection.findFrom(doc.resolve(startOf(doc, 2)), -1, true) as PMSelection
    ed.view.dispatch(tr.setSelection(TextSelection.create(doc, posIn(ed, 0, 2), last.head)))
    expect(extend('ArrowDown')).toBe(true)
    expect(ends()).toEqual([
      [0, 2],
      [2, 0],
    ])
  })

  it('pass a divider on either side of the table', () => {
    const ed = build([
      [A, 0, 'above'],
      [B, 0, '---'],
      [C, 0, SMALL_TABLE],
      [D, 0, '---'],
      [E, 0, 'below'],
    ])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    caret(ed, 0, 2)
    expect(extend('ArrowDown')).toBe(true)
    expect(ends()).toEqual([
      [0, 2],
      [4, 0],
    ])
    caret(ed, 4, 2)
    expect(extend('ArrowUp')).toBe(true)
    expect(ends()).toEqual([
      [4, 2],
      [0, 5],
    ])
  })

  it('end in the table where only a divider is past it, before it or after', () => {
    const ed = build([
      [A, 0, '---'],
      [B, 0, SMALL_TABLE],
      [C, 0, 'between'],
      [D, 0, SMALL_TABLE],
      [E, 0, '---'],
    ])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    caret(ed, 2, 2)
    extend('ArrowDown')
    expect(ends()[1]).toEqual([3, 1])
    expect(ed.state.selection.$head.parent.textContent).toBe('b')
    caret(ed, 2, 2)
    extend('ArrowUp')
    expect(ends()[1]).toEqual([1, 0])
    expect(ed.state.selection.$head.parent.textContent).toBe('h')
  })

  it('from the start of a line under a divider take the table over it, not the divider alone', () => {
    const ed = build([
      [A, 0, SMALL_TABLE],
      [B, 0, '---'],
      [C, 0, 'below'],
    ])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    caret(ed, 2, 0)
    expect(extend('ArrowUp')).toBe(true)
    expect(ed.state.selection).toBeInstanceOf(CellSelection)
  })

  it('from a table to the end of the next, not into the line after', () => {
    const ed = build([
      [A, 0, SMALL_TABLE],
      [B, 0, SMALL_TABLE],
      [C, 0, 'below'],
    ])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    const last = PMSelection.findFrom(ed.state.doc.resolve(startOf(ed.state.doc, 1)), -1, true)
    ed.view.dispatch(ed.state.tr.setSelection(last as PMSelection))
    expect(extend('ArrowDown')).toBe(true)
    expect(ends()).toEqual([
      [0, 1],
      [1, 1],
    ])
    expect(ed.state.selection.$head.parent.textContent).toBe('b')
  })

  it('leave the selection as it is where an empty table holds nothing to take', () => {
    const EMPTY = '|  |  |\n| --- | --- |\n|  |  |'
    const ed = build([
      [A, 0, 'above'],
      [B, 0, EMPTY],
    ])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    caret(ed, 0, 5)
    const before = ed.state
    expect(extend('ArrowDown')).toBe(true)
    expect(ed.state).toBe(before)
    ed.destroy()

    const divider = build([
      [A, 0, '---'],
      [B, 0, EMPTY],
    ])
    vi.spyOn(divider.view, 'endOfTextblock').mockReturnValue(true)
    divider.view.dispatch(divider.state.tr.setSelection(NodeSelection.create(divider.state.doc, 1)))
    const selected = divider.state
    expect(extend('ArrowDown')).toBe(true)
    expect(divider.state).toBe(selected)
  })

  it('then Backspace is taken: the browser deletes nothing more', () => {
    const ed = build([
      [A, 0, 'above'],
      [B, 0, SMALL_TABLE],
    ])
    vi.spyOn(ed.view, 'endOfTextblock').mockReturnValue(true)
    caret(ed, 0, 2)
    extend('ArrowDown')
    expect(press(ed, 'Backspace')).toBe(true)
  })

  it('are the browser’s where everything is selected', () => {
    editor = openPage([[A, 0, 'above']])
    editor.commands.selectAll()
    expect(extend('ArrowDown')).toBe(false)
    expect(extend('ArrowUp')).toBe(false)
  })

  it('are the browser’s away from a table', () => {
    editor = openPage([
      [A, 0, 'above'],
      [B, 0, 'middle'],
      [C, 0, SMALL_TABLE],
    ])
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    caret(editor, 0, 0)
    expect(extend('ArrowDown')).toBe(false)
  })
})
