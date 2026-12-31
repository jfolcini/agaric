/**
 * Page mode's collapse: a collapsed block hides the deeper blocks that
 * follow it, from block mode's own saved layout, which a toggle writes; the
 * caret's block always shows; Enter keeps what a collapsed block hides with
 * it; and typing redraws nothing.
 *
 * Equivalent mutants, accepted: the extension's name and the plugin key's,
 * which nothing looks up by name.
 */

import type { Editor } from '@tiptap/core'
import type { NodeType } from '@tiptap/pm/model'
import {
  EditorState,
  NodeSelection,
  Plugin,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { loadCollapsedIds } from '@/components/block-tree/use-block-collapse'
import {
  blockId,
  caret,
  FakeBackend,
  idMinter,
  openPage,
  PAGE,
  posIn,
  press,
  type Row,
  rowsOf,
  treeRows,
  type,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import {
  canMerge,
  deleteBlocks,
  dropBlock,
  mergeBlock,
  moveBlocks,
} from '@/editor/page-mode/page-block-actions'
import {
  foldAllHeadings,
  foldIn,
  foldOf,
  isHiddenAt,
  pageCollapseKey,
  toggleFold,
  unfoldHeading,
  unfoldOver,
} from '@/editor/page-mode/page-collapse'
import { PAGE_BLOCK, startOf } from '@/editor/page-mode/page-document'
import { indentBlocks, indentIds, outdentIds } from '@/editor/page-mode/page-keys'
import { createSaveState, savePage } from '@/editor/page-mode/page-save'
import { applyRemote } from '@/editor/page-mode/remote-patch'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'

const [A, B, C, D, E, F] = [1, 2, 3, 4, 5, 6].map(blockId) as [
  string,
  string,
  string,
  string,
  string,
  string,
]
const NEW_1 = idMinter()()

let editor: Editor | null = null

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  editor?.destroy()
  editor = null
})

function build(rows: Row[], pageId?: string): Editor {
  editor = openPage(rows, idMinter(), undefined, undefined, undefined, pageId)
  return editor
}

/** The ids of the blocks shown hidden. */
function hidden(ed: Editor): string[] {
  return [...ed.view.dom.querySelectorAll('.page-block-hidden')].map(
    (el) => el.getAttribute('data-page-block-id') ?? '',
  )
}

function toggle(ed: Editor, id: string): boolean {
  return toggleFold(id)(ed.state, ed.view.dispatch)
}

/** The index of the block the caret is in. */
const caretBlock = (ed: Editor): number => ed.state.selection.$head.index(0)

const TREE: Row[] = [
  [A, 0, 'a'],
  [B, 1, 'b'],
  [C, 2, 'c'],
  [D, 1, 'd'],
  [E, 0, 'e'],
]

describe('every heading at once', () => {
  const PAGE_ROWS: Row[] = [
    [A, 0, '# Plan'],
    [B, 0, 'text'],
    [C, 0, '## Part'],
    [D, 0, 'more'],
    [E, 1, 'under it'],
    [F, 0, '# Empty'],
  ]

  it('collapses the headings with something under them, the caret on its own, and expands them', () => {
    const ed = build(PAGE_ROWS, PAGE)
    toggle(ed, D)
    caret(ed, 3, 2)

    foldAllHeadings(ed.view, true)
    expect(hidden(ed)).toEqual([B, C, D, E])
    expect(caretBlock(ed)).toBe(0)
    expect(loadCollapsedIds(PAGE)).toEqual(new Set([D, A, C]))

    foldAllHeadings(ed.view, false)
    expect(hidden(ed)).toEqual([E])
    expect(loadCollapsedIds(PAGE)).toEqual(new Set([D]))
  })

  it('leaves a caret that stays in sight where it is', () => {
    const ed = build(PAGE_ROWS, PAGE)
    caret(ed, 5, 3)
    const { from } = ed.state.selection
    foldAllHeadings(ed.view, true)
    expect(ed.state.selection.from).toBe(from)

    foldAllHeadings(ed.view, false)
    caret(ed, 3, 2)
    const inPart = ed.state.selection.from
    foldAllHeadings(ed.view, false)
    expect(ed.state.selection.from).toBe(inPart)
  })

  it('leaves a selection of whole blocks as it is', () => {
    const ed = build(PAGE_ROWS, PAGE)
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 0)))
    foldAllHeadings(ed.view, true)
    expect(hidden(ed)).toEqual([B, C, D, E])
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
  })
})

describe('collapse', () => {
  it('hides the deeper blocks after a collapsed block, up to the next as shallow, and shows them again', () => {
    const ed = build(TREE)
    caret(ed, 4, 0)

    expect(toggle(ed, B)).toBe(true)
    expect(hidden(ed)).toEqual([C])
    expect(toggle(ed, A)).toBe(true)
    expect(hidden(ed)).toEqual([B, C, D])
    expect(toggle(ed, A)).toBe(true)
    expect(hidden(ed)).toEqual([C])
    // A block with nothing under it has nothing to collapse.
    expect(toggle(ed, E)).toBe(false)
    // With no page, the layout stays in memory.
    expect(localStorage.length).toBe(0)
  })

  it('unfolds a heading, and leaves another block or one that is gone as it is', () => {
    const ed = build([
      [A, 0, '# a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
    ])
    caret(ed, 0, 0)
    toggle(ed, B)
    toggle(ed, A)

    unfoldHeading(ed.view, 'GONE')
    expect(hidden(ed)).toEqual([B, C])
    unfoldHeading(ed.view, A)
    expect(hidden(ed)).toEqual([C])
    unfoldHeading(ed.view, B)
    expect(hidden(ed)).toEqual([C])
  })

  it('opens every fold over a block, and no other', () => {
    const ed = build([
      [A, 0, '# a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [D, 0, '# d'],
      [E, 0, 'e'],
    ])
    caret(ed, 0, 0)
    toggle(ed, B)
    toggle(ed, A)
    toggle(ed, D)

    unfoldOver(ed.view, 'GONE')
    unfoldOver(ed.view, A)
    expect(hidden(ed)).toEqual([B, C, E])
    unfoldOver(ed.view, C)
    expect(hidden(ed)).toEqual([E])
  })

  it('opens with block mode’s saved layout for the page, and saves a toggle there, pruned to the page’s blocks', () => {
    writePreference(PREFERENCES.blockCollapse, [B, 'GONE'], PAGE)
    const ed = build(TREE, PAGE)
    caret(ed, 4, 0)

    expect(hidden(ed)).toEqual([C])
    toggle(ed, A)
    expect(readPreference(PREFERENCES.blockCollapse, PAGE)).toEqual([B, A])
    toggle(ed, B)
    expect([...loadCollapsedIds(PAGE)]).toEqual([A])
    expect(hidden(ed)).toEqual([B, C, D])

    // Typing, or a change to the blocks, writes nothing there; only a toggle does.
    const write = vi.spyOn(window.localStorage, 'setItem')
    try {
      type(ed, 'x')
      press(ed, 'Enter')
      expect(write).not.toHaveBeenCalled()
      toggle(ed, A)
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      write.mockRestore()
    }
  })

  it('with no page, opens with nothing collapsed, whatever block mode’s old global layout holds', () => {
    writePreference(PREFERENCES.blockCollapseLegacy, [A])
    const ed = build(TREE)

    expect(hidden(ed)).toEqual([])
  })

  it('a state made again where it stands, as a sync’s history drop does, keeps the caret’s block shown', () => {
    writePreference(PREFERENCES.blockCollapse, [A], PAGE)
    const ed = build(TREE, PAGE)
    caret(ed, 2, 1)
    const remake = () => {
      const { doc, selection, plugins } = ed.state
      ed.view.updateState(EditorState.create({ doc, selection, plugins }))
    }

    remake()
    expect(hidden(ed)).toEqual([])
    caret(ed, 4, 0)
    expect(hidden(ed)).toEqual([B, C, D])

    ed.commands.selectAll()
    remake()
    expect(hidden(ed)).toEqual([B, C, D])
  })

  it('shows the caret’s block: a collapsed block above it shows what it hides until the caret leaves, unsaved', () => {
    writePreference(PREFERENCES.blockCollapse, [A], PAGE)
    const ed = build(TREE, PAGE)
    caret(ed, 4, 0)
    expect(hidden(ed)).toEqual([B, C, D])

    caret(ed, 2, 1)

    expect(hidden(ed)).toEqual([])
    expect(readPreference(PREFERENCES.blockCollapse, PAGE)).toEqual([A])
    caret(ed, 3, 1)
    expect(hidden(ed)).toEqual([])
    caret(ed, 4, 0)
    expect(hidden(ed)).toEqual([B, C, D])
  })

  it('the reveal follows the caret from under one collapsed block to under another, and opens no other', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 0, 'c'],
      [D, 1, 'd'],
      [E, 0, 'e'],
      [F, 1, 'f'],
    ])
    caret(ed, 0, 1)
    for (const id of [A, C, E]) toggle(ed, id)
    expect(hidden(ed)).toEqual([B, D, F])
    // A caret before a block stays where it is.
    expect(ed.state.selection.from).toBe(posIn(ed, 0, 1))

    caret(ed, 3, 1)
    expect(hidden(ed)).toEqual([B, F])
    caret(ed, 1, 1)
    expect(hidden(ed)).toEqual([D, F])
  })

  it('a selection of the whole page reveals nothing, and Ctrl+. on it collapses nothing', () => {
    const ed = build(TREE)
    caret(ed, 4, 0)
    toggle(ed, A)

    ed.commands.selectAll()

    expect(ed.state.selection.$head.depth).toBe(0)
    expect(hidden(ed)).toEqual([B, C, D])
    expect(press(ed, '.', { ctrlKey: true })).toBe(false)
    expect(hidden(ed)).toEqual([B, C, D])
  })

  it('the block menu collapses and expands a block while the whole page is selected', () => {
    const ed = build(TREE)
    ed.commands.selectAll()

    expect(toggle(ed, A)).toBe(true)
    expect(hidden(ed)).toEqual([B, C, D])
    expect(toggle(ed, A)).toBe(true)
    expect(hidden(ed)).toEqual([])
  })

  it('a block left first with its parent cut away is under no collapsed block', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 0, 'c'],
      [D, 1, 'd'],
    ])
    caret(ed, 0, 0)
    toggle(ed, C)
    caret(ed, 1, 1)

    ed.view.dispatch(ed.state.tr.delete(0, ed.state.doc.child(0).nodeSize))

    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [B, 0],
      [C, 0],
      [D, 1],
    ])
    expect(hidden(ed)).toEqual([D])
  })

  it('a block with nothing under it has no fold: no collapse, no Ctrl+., nothing for the menu', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
    ])
    caret(ed, 0, 1)

    expect(press(ed, '.', { ctrlKey: true })).toBe(false)
    expect(toggle(ed, A)).toBe(false)
    expect(toggle(ed, 'UNKNOWN')).toBe(false)
    expect(foldOf(ed.state, A)).toBeNull()
    expect(foldOf(ed.state, 'UNKNOWN')).toBeNull()
    expect(foldOf(ed.state, B)).toBe('expanded')
    toggle(ed, B)
    expect(foldOf(ed.state, B)).toBe('collapsed')
    expect(hidden(ed)).toEqual([C])
  })

  it('collapsing a block with the caret under it takes the caret to the block', () => {
    const ed = build(TREE)
    caret(ed, 2, 1)

    toggle(ed, A)

    expect(caretBlock(ed)).toBe(0)
    expect(hidden(ed)).toEqual([B, C, D])
  })

  it('Ctrl+. collapses and expands the caret’s block, and leaves the key alone on a block with nothing under it', () => {
    const ed = build(TREE)
    caret(ed, 0, 1)

    expect(press(ed, '.', { ctrlKey: true })).toBe(true)
    expect(hidden(ed)).toEqual([B, C, D])
    // The caret in the block itself stays where it is.
    expect(ed.state.selection.from).toBe(posIn(ed, 0, 1))
    expect(press(ed, 'x')).toBe(false)
    expect(hidden(ed)).toEqual([B, C, D])
    expect(press(ed, '.', { ctrlKey: true })).toBe(true)
    expect(hidden(ed)).toEqual([])
    caret(ed, 4, 0)
    expect(press(ed, '.', { ctrlKey: true })).toBe(false)
  })

  it('a block moved under a collapsed block is hidden with what it hides', () => {
    const ed = build(TREE)
    caret(ed, 0, 0)
    toggle(ed, A)

    indentIds(() => [E])(ed.state, ed.view.dispatch)

    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [A, 0],
      [B, 1],
      [C, 2],
      [D, 1],
      [E, 1],
    ])
    expect(hidden(ed)).toEqual([B, C, D, E])
  })

  it('Tab on the caret’s block into a collapsed block shows it there, with what the block hides', () => {
    const ed = build(TREE)
    caret(ed, 0, 0)
    toggle(ed, A)
    caret(ed, 4, 1)

    expect(press(ed, 'Tab')).toBe(true)

    expect(rowsOf(ed.state.doc)[4]).toEqual([E, 1, 'e'])
    expect(caretBlock(ed)).toBe(4)
    expect(hidden(ed)).toEqual([])
  })

  it('collapsing a block leaves a caret after what it hides where it is', () => {
    const ed = build(TREE)
    caret(ed, 4, 1)

    toggle(ed, A)

    expect(ed.state.selection.from).toBe(posIn(ed, 4, 1))
  })

  it('asked without a dispatch, says whether a block folds', () => {
    const ed = build(TREE)

    expect(toggleFold(A)(ed.state)).toBe(true)
    expect(toggleFold(E)(ed.state)).toBe(false)
  })

  it('Ctrl+. on a block whose rule is selected collapses that block', () => {
    const ed = build([
      [A, 0, '---'],
      [B, 1, 'b'],
    ])
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 1)))
    expect(ed.state.selection.$head.depth).toBe(1)

    expect(press(ed, '.', { ctrlKey: true })).toBe(true)

    expect(hidden(ed)).toEqual([B])
  })

  it('a block with blocks under it is drawn expanded or collapsed', () => {
    const ed = build(TREE)
    const foldOfBlock = (index: number) =>
      foldIn(
        pageCollapseKey
          .getState(ed.state)
          ?.decorations.find(startOf(ed.state.doc, index), startOf(ed.state.doc, index + 1)) ?? [],
      )

    expect(foldOfBlock(0)).toBe('expanded')
    toggle(ed, A)
    expect(foldOfBlock(0)).toBe('collapsed')
  })

  it('says a position is hidden only inside a block a collapsed block hides, and never in block mode', () => {
    const ed = build(TREE)
    caret(ed, 4, 0)
    toggle(ed, A)
    const { doc } = ed.state

    expect(isHiddenAt(ed.state, posIn(ed, 1, 0))).toBe(true)
    // Inside the block, before its text.
    expect(isHiddenAt(ed.state, startOf(doc, 2) + 1)).toBe(true)
    expect(isHiddenAt(ed.state, posIn(ed, 0, 0))).toBe(false)
    // Between blocks, in none.
    expect(isHiddenAt(ed.state, startOf(doc, 1))).toBe(false)
    expect(isHiddenAt(EditorState.create({ doc }), posIn(ed, 1, 0))).toBe(false)
  })

  it('the caret moving between blocks under expanded blocks works out nothing again', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 0, 'c'],
      [D, 1, 'd'],
    ])
    caret(ed, 1, 1)
    const before = pageCollapseKey.getState(ed.state)?.hidden

    caret(ed, 3, 1)

    // A new set hides the grip (`page-gutter.ts`), as a change to what is hidden does.
    expect(pageCollapseKey.getState(ed.state)?.hidden).toBe(before)
  })

  it('typing in a block works out nothing again: what is hidden is mapped', () => {
    const ed = build(TREE)
    caret(ed, 0, 1)
    toggle(ed, A)
    const before = pageCollapseKey.getState(ed.state)?.hidden

    // Longer than a block after it, so what it hides moves past where it was.
    type(ed, ' and more')

    expect(pageCollapseKey.getState(ed.state)?.hidden).toBe(before)
    expect(hidden(ed)).toEqual([B, C, D])
    expect(rowsOf(ed.state.doc)[0]).toEqual([A, 0, 'a and more'])
  })
})

describe('heading sections (#7040)', () => {
  const ROWS: Row[] = [
    [A, 0, '## One'],
    [B, 0, 'b'],
    [C, 1, 'c'],
    [D, 0, '## Two'],
    [E, 0, 'e'],
  ]

  it('a collapsed heading hides its section up to the next heading of its level', () => {
    const ed = build(ROWS)
    caret(ed, 4, 0)
    expect(foldOf(ed.state, A)).toBe('expanded')
    expect(toggle(ed, A)).toBe(true)
    expect(hidden(ed)).toEqual([B, C])
  })

  it('a heading right before its peer folds nothing', () => {
    const ed = build([
      [A, 0, '## One'],
      [B, 0, '## Two'],
      [C, 0, 'c'],
    ])
    expect(foldOf(ed.state, A)).toBeNull()
    expect(toggle(ed, A)).toBe(false)
  })

  it('shows the caret’s block in a collapsed heading’s section until the caret leaves', () => {
    const ed = build(ROWS)
    caret(ed, 4, 0)
    toggle(ed, A)
    caret(ed, 1, 0)
    expect(hidden(ed)).toEqual([])
    caret(ed, 4, 0)
    expect(hidden(ed)).toEqual([B, C])
  })

  it('Enter at the end of a collapsed heading expands it, and the new block opens its section', () => {
    const ed = build(ROWS)
    caret(ed, 4, 0)
    toggle(ed, A)
    caret(ed, 0, 3)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '## One'],
      [NEW_1, 0, ''],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [D, 0, '## Two'],
      [E, 0, 'e'],
    ])
    expect(caretBlock(ed)).toBe(1)
    expect(foldOf(ed.state, A)).toBe('expanded')
    caret(ed, 5, 0)
    expect(hidden(ed)).toEqual([])
  })

  it('Enter at the end of a collapsed heading with blocks under it makes the new block the first of them', () => {
    const ed = build([
      [A, 0, '## One'],
      [B, 1, 'b'],
      [C, 0, 'c'],
      [D, 0, '## Two'],
    ])
    caret(ed, 3, 0)
    toggle(ed, A)
    caret(ed, 0, 3)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '## One'],
      [NEW_1, 1, ''],
      [B, 1, 'b'],
      [C, 0, 'c'],
      [D, 0, '## Two'],
    ])
    expect(caretBlock(ed)).toBe(1)
    expect(foldOf(ed.state, A)).toBe('expanded')
  })

  it('a move steps over a collapsed heading and its section; a collapsed one carries its own', () => {
    const ed = build(ROWS)
    caret(ed, 4, 0)
    toggle(ed, A)
    toggle(ed, D)

    expect(moveBlocks([D], -1)(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([D, E, A, B, C])
    expect(moveBlocks([D], 1)(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, B, C, D, E])
  })

  it('a selected block a collapsed heading among the selection carries moves only with it', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, D)

    expect(moveBlocks([D, E], -1)(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, D, E, B, C])
  })

  it('a collapsed heading’s drag carries its section; an expanded one’s moves its own line', () => {
    const ed = build(ROWS)
    caret(ed, 4, 0)
    expect(dropBlock(A, 5, 0)(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([B, C, D, E, A])
    ed.destroy()

    const folded = build(ROWS)
    caret(folded, 4, 0)
    toggle(folded, A)
    expect(dropBlock(A, 5, 0)(folded.state, folded.view.dispatch)).toBe(true)
    expect(rowsOf(folded.state.doc).map(([id]) => id)).toEqual([D, E, A, B, C])
  })
})

describe('a block landing in a collapsed section (#7040 decision 30)', () => {
  const ROWS: Row[] = [
    [A, 0, 'a'],
    [B, 0, '## Two'],
    [C, 0, 'c'],
    [D, 0, '## Three'],
  ]
  const saved = (ed: Editor): ReadonlySet<string> =>
    pageCollapseKey.getState(ed.state)?.collapsed ?? new Set()

  it('unfolds the heading a move takes a block into', () => {
    const ed = build(ROWS)
    caret(ed, 3, 0)
    toggle(ed, B)

    expect(moveBlocks([A], 1)(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([B, C, A, D])
    expect(saved(ed).has(B)).toBe(false)
    expect(hidden(ed)).toEqual([])
  })

  it('unfolds the heading a drop lands a block in', () => {
    const ed = build(ROWS)
    caret(ed, 3, 0)
    toggle(ed, B)

    expect(dropBlock(A, 3, 0)(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([B, C, A, D])
    expect(saved(ed).has(B)).toBe(false)
  })

  it('unfolds the heading an indent takes a block into', () => {
    const ed = build([
      [A, 0, '## One'],
      [B, 0, 'b'],
      [C, 0, '## Two'],
    ])
    caret(ed, 2, 0)
    toggle(ed, A)

    expect(indentBlocks(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '## One'],
      [B, 0, 'b'],
      [C, 1, '## Two'],
    ])
    expect(saved(ed).has(A)).toBe(false)
  })

  it('leaves a section folded when what moves stays out of it', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, B)

    expect(moveBlocks([D], -1)(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, D, B, C])
    expect(saved(ed).has(B)).toBe(true)
    expect(hidden(ed)).toEqual([C])
  })
})

describe('a selection with a collapsed heading (#7040 decision 30)', () => {
  const ROWS: Row[] = [
    [A, 0, 'a'],
    [B, 0, '## Two'],
    [C, 0, 'c'],
    [D, 1, 'd'],
    [E, 0, '## Three'],
  ]

  it('deletes the section the heading hides with it', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, B)

    expect(deleteBlocks([B])(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, E])
  })

  it('indents and outdents the section the heading hides with it', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, B)

    expect(indentIds(() => [B])(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [A, 0],
      [B, 1],
      [C, 1],
      [D, 2],
      [E, 0],
    ])
    expect(outdentIds(() => [B])(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [A, 0],
      [B, 0],
      [C, 0],
      [D, 1],
      [E, 0],
    ])
    expect(hidden(ed)).toEqual([C, D])
  })

  it('takes only the selected part of a section shown for the caret', () => {
    const ed = build([
      [A, 0, 'a'],
      [B, 0, '## Two'],
      [C, 0, 'c'],
      [D, 0, 'd'],
      [E, 0, '## Three'],
    ])
    caret(ed, 0, 0)
    toggle(ed, B)
    // The selection's head in the section shows it: the heading folds nothing now.
    ed.commands.setTextSelection({ from: posIn(ed, 1, 1), to: posIn(ed, 2, 1) })
    expect(hidden(ed)).toEqual([])

    expect(indentBlocks(ed.state, ed.view.dispatch)).toBe(true)
    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [A, 0],
      [B, 1],
      [C, 1],
      [D, 0],
      [E, 0],
    ])
  })
})

describe('Enter in a collapsed block', () => {
  const ROWS: Row[] = [
    [A, 0, 'ab'],
    [B, 1, 'b'],
    [C, 0, 'c'],
  ]

  it('at its end makes the new block after what it hides, which stays the block’s', () => {
    const ed = build(ROWS)
    caret(ed, 0, 2)
    toggle(ed, A)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [NEW_1, 0, ''],
      [C, 0, 'c'],
    ])
    expect(caretBlock(ed)).toBe(2)
    expect(hidden(ed)).toEqual([B])
  })

  it('at its end, with nothing after what it hides, makes the new block the page’s last', () => {
    const ed = build([
      [A, 0, 'ab'],
      [B, 1, 'b'],
    ])
    caret(ed, 0, 2)
    toggle(ed, A)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [NEW_1, 0, ''],
    ])
    expect(caretBlock(ed)).toBe(2)
  })

  it('in its text moves the text after the caret there too', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [NEW_1, 0, 'b'],
      [C, 0, 'c'],
    ])
    expect(caretBlock(ed)).toBe(2)
  })

  it('at its start makes the new block before it, and what it hides stays after its text', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, A)

    press(ed, 'Enter')

    expect(rowsOf(ed.state.doc)).toEqual([
      [NEW_1, 0, ''],
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, 'c'],
    ])
    expect(hidden(ed)).toEqual([B])
  })

  it('then Ctrl+Z takes back the Enter, not a peer’s edit of what the block hides since', async () => {
    const ed = build(ROWS)
    const backend = new FakeBackend(ROWS)
    const save = createSaveState(PAGE, treeRows(ROWS), ed.state.doc)
    caret(ed, 0, 2)
    toggle(ed, A)
    press(ed, 'Enter')
    await savePage(ed.state.doc, save, backend)
    await backend.edit(B, 'b from a peer')
    applyRemote(ed.view, save, await backend.tree(), idMinter('01KEPT'))

    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'b from a peer'],
      [C, 0, 'c'],
    ])
  })
})

describe('a change from elsewhere with the caret in a collapsed block', () => {
  const ROWS: Row[] = [
    [A, 0, 'a'],
    [B, 1, 'b'],
    [C, 0, 'c'],
    [D, 0, 'd'],
  ]

  async function movedElsewhere(parentId: string, index: number, before?: Plugin) {
    const ed = build(ROWS)
    if (before !== undefined) ed.registerPlugin(before, (plugin, plugins) => [plugin, ...plugins])
    const backend = new FakeBackend(ROWS)
    const save = createSaveState(PAGE, treeRows(ROWS), ed.state.doc)
    caret(ed, 0, 1)
    toggle(ed, A)
    await backend.move(B, parentId, index)
    applyRemote(ed.view, save, await backend.tree(), idMinter('01KEPT'))
    backend.reset()
    await savePage(ed.state.doc, save, backend)
    return { ed, backend }
  }

  it('leaves a block it hid where a peer moved it, under a later block, and no save moves it back', async () => {
    const { ed, backend } = await movedElsewhere(C, 0)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [C, 0, 'c'],
      [B, 1, 'b'],
      [D, 0, 'd'],
    ])
    expect(backend.calls).toEqual([])
  })

  it('leaves it there too when a rule before this one adds to the change, as the id rules can', async () => {
    const adds = new Plugin({
      appendTransaction: (transactions, _before, after) =>
        transactions.some((tr) => tr.docChanged) ? after.tr.setMeta('added', true) : null,
    })

    const { ed } = await movedElsewhere(C, 0, adds)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [C, 0, 'c'],
      [B, 1, 'b'],
      [D, 0, 'd'],
    ])
  })

  it('leaves a block it hid where a peer moved it, before the collapsed block', async () => {
    const { ed, backend } = await movedElsewhere(PAGE, 0)

    expect(rowsOf(ed.state.doc)).toEqual([
      [B, 0, 'b'],
      [A, 0, 'a'],
      [C, 0, 'c'],
      [D, 0, 'd'],
    ])
    expect(backend.calls).toEqual([])
  })
})

describe('a paste of blocks into a collapsed block', () => {
  const ROWS: Row[] = [
    [A, 0, 'ab'],
    [B, 1, 'b'],
    [C, 0, 'c'],
  ]

  it('at its end puts the new blocks after what it hides, which stays the block’s', () => {
    const ed = build(ROWS)
    caret(ed, 0, 2)
    toggle(ed, A)

    ed.view.pasteHTML('<p>x</p><p>y</p>')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'abx'],
      [B, 1, 'b'],
      [NEW_1, 0, 'y'],
      [C, 0, 'c'],
    ])
    expect(hidden(ed)).toEqual([B])
    expect(ed.state.selection.from).toBe(posIn(ed, 2, 1))
  })

  it('in its text moves the text after the cursor there too, and a single paragraph splits nothing', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)

    ed.view.pasteHTML('<p>x</p><p>y</p>')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ax'],
      [B, 1, 'b'],
      [NEW_1, 0, 'yb'],
      [C, 0, 'c'],
    ])
    expect(ed.state.selection.from).toBe(posIn(ed, 2, 1))

    ed.commands.undo()
    expect(rowsOf(ed.state.doc)).toEqual(ROWS)
    expect(hidden(ed)).toEqual([B])

    caret(ed, 0, 1)
    ed.view.pasteHTML('<p>z</p>')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'azb'],
      [B, 1, 'b'],
      [C, 0, 'c'],
    ])
  })
})

describe('a paste over the whole page', () => {
  it('replaces it as it would, though its first block is collapsed', () => {
    const ed = build([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, 'c'],
    ])
    caret(ed, 0, 1)
    toggle(ed, A)
    ed.commands.selectAll()

    ed.view.pasteHTML('<p>x</p><p>y</p>')

    expect(rowsOf(ed.state.doc).map(([, depth, text]) => [depth, text])).toEqual([
      [0, 'x'],
      [0, 'y'],
    ])
  })
})

describe('a block put between a collapsed block and what it hides', () => {
  const ROWS: Row[] = [
    [A, 0, 'ab'],
    [B, 1, 'b'],
    [C, 0, 'c'],
  ]
  const [X, Y] = [blockId(8), blockId(9)]

  /** Put blocks in at `index`, as `[id, depth, text]`, and `select` what the transaction selects. */
  function insert(
    ed: Editor,
    index: number,
    blocks: Array<[string, number, string]>,
    select: (tr: Transaction) => Transaction = (tr) => tr,
  ): void {
    const { schema, doc } = ed.state
    const nodes = blocks.map(([id, depth, text]) =>
      (schema.nodes[PAGE_BLOCK] as NodeType).create(
        { blockId: id, depth },
        (schema.nodes['paragraph'] as NodeType).create(null, schema.text(text)),
      ),
    )
    ed.view.dispatch(select(ed.state.tr.insert(startOf(doc, index), nodes)))
  }

  it('goes after what it hides, and the cursor stays where it was', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)

    insert(ed, 1, [[X, 0, 'x']])

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [X, 0, 'x'],
      [C, 0, 'c'],
    ])
    expect(hidden(ed)).toEqual([B])
    expect(ed.state.selection.from).toBe(posIn(ed, 0, 1))
  })

  it('goes after what it hides selected, as the change selected it', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)

    insert(ed, 1, [[X, 0, 'x']], (tr) =>
      tr.setSelection(NodeSelection.create(tr.doc, startOf(tr.doc, 1))),
    )

    const { from, to } = ed.state.selection
    expect([from, to]).toEqual([startOf(ed.state.doc, 2), startOf(ed.state.doc, 3)])
  })

  it('leaves a selection reaching past it on the text it held', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)

    insert(ed, 1, [[X, 0, 'x']], (tr) =>
      tr.setSelection(TextSelection.create(tr.doc, startOf(tr.doc, 1) + 2, startOf(tr.doc, 3) + 3)),
    )

    expect(ed.state.selection.head).toBe(posIn(ed, 3, 1))
  })

  it('goes after what it hides, but a block under the collapsed block stays its', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)

    insert(ed, 1, [
      [Y, 1, 'y'],
      [X, 0, 'x'],
    ])

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [Y, 1, 'y'],
      [B, 1, 'b'],
      [X, 0, 'x'],
      [C, 0, 'c'],
    ])
    expect(hidden(ed)).toEqual([Y, B])
  })

  it('moves nothing when the change takes the collapsed block, or what it hides, away', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)

    ed.view.dispatch(ed.state.tr.delete(startOf(ed.state.doc, 0), startOf(ed.state.doc, 1)))
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([B, C])

    ed.commands.undo()
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, B, C])
    ed.view.dispatch(ed.state.tr.delete(startOf(ed.state.doc, 1), startOf(ed.state.doc, 2)))
    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, C])
  })

  it('with nothing put between, Tab on a selection from a block below back into the collapsed block keeps that selection', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)
    toggle(ed, A)
    const { doc, tr } = ed.state
    ed.view.dispatch(tr.setSelection(TextSelection.create(doc, posIn(ed, 2, 1), posIn(ed, 0, 1))))

    expect(press(ed, 'Tab')).toBe(true)

    expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
      [A, 0],
      [B, 1],
      [C, 1],
    ])
    expect([ed.state.selection.anchor, ed.state.selection.head]).toEqual([
      posIn(ed, 2, 1),
      posIn(ed, 0, 1),
    ])
  })

  it('is left where it is when the collapsed block is expanded, or the cursor is not in it', () => {
    const ed = build(ROWS)
    caret(ed, 0, 1)

    insert(ed, 1, [[X, 0, 'x']])

    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, X, B, C])

    ed.commands.undo()
    toggle(ed, A)
    caret(ed, 2, 0)
    insert(ed, 1, [[X, 0, 'x']])

    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([A, X, B, C])
  })
})

describe('Backspace and Delete next to a collapsed block', () => {
  const ROWS: Row[] = [
    [A, 0, 'ab'],
    [B, 1, 'b'],
    [C, 0, 'c'],
    [D, 1, 'd'],
  ]

  it('Backspace at the start of the block after what it hides joins the collapsed block, which unfolds over the blocks it brings', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, A)
    caret(ed, 2, 0)

    expect(press(ed, 'Backspace')).toBe(true)

    // The block's own blocks go under the collapsed block, and stay in view.
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'abc'],
      [B, 1, 'b'],
      [D, 1, 'd'],
    ])
    expect(hidden(ed)).toEqual([])
    expect(ed.state.selection.$head.index(0)).toBe(0)
    expect(ed.state.selection.from).toBe(posIn(ed, 0, 2))
  })

  it('an empty collapsed block that takes in one with blocks of its own unfolds too', () => {
    const ed = build([[A, 0, ''], ...ROWS.slice(1)])
    caret(ed, 0, 0)
    toggle(ed, A)
    caret(ed, 2, 0)

    expect(press(ed, 'Backspace')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'c'],
      [B, 1, 'b'],
      [D, 1, 'd'],
    ])
    expect(hidden(ed)).toEqual([])
  })

  it('Delete at the end of a collapsed heading joins the next heading, whose section stays in view', () => {
    const ed = build([
      [A, 0, '# a'],
      [B, 0, 'b'],
      [C, 0, '# c'],
      [D, 0, 'd'],
    ])
    caret(ed, 0, 1)
    toggle(ed, A)

    expect(press(ed, 'Delete')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '# ac'],
      [B, 0, 'b'],
      [D, 0, 'd'],
    ])
    expect(hidden(ed)).toEqual([])
  })

  it('an empty collapsed block that becomes a heading unfolds, so its section stays in view', () => {
    const ed = build([
      [A, 0, ''],
      [B, 1, 'b'],
      [C, 0, '# c'],
      [D, 0, 'd'],
    ])
    caret(ed, 0, 0)
    toggle(ed, A)

    expect(press(ed, 'Delete')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '# c'],
      [B, 1, 'b'],
      [D, 0, 'd'],
    ])
    expect(hidden(ed)).toEqual([])
  })

  it('on an empty block it takes the block away and leaves the cursor at the end of the collapsed block, which stays collapsed', () => {
    const ed = build([
      [A, 0, 'ab'],
      [B, 1, 'b'],
      [C, 0, ''],
    ])
    caret(ed, 0, 0)
    toggle(ed, A)
    caret(ed, 2, 0)

    press(ed, 'Backspace')
    type(ed, 'x')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'abx'],
      [B, 1, 'b'],
    ])
    expect(hidden(ed)).toEqual([B])
  })

  it('Backspace after a block shown is the join it was, into that block', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, A)
    toggle(ed, A)
    caret(ed, 2, 0)

    press(ed, 'Backspace')

    expect(rowsOf(ed.state.doc).slice(0, 2)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'bc'],
    ])
  })

  it('Delete at the end of a collapsed block joins the block after what it hides, not the first it hides', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, A)
    caret(ed, 0, 2)

    expect(press(ed, 'Delete')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'abc'],
      [B, 1, 'b'],
      [D, 1, 'd'],
    ])
    expect(hidden(ed)).toEqual([])
    expect(ed.state.selection.from).toBe(posIn(ed, 0, 2))
  })

  it('Delete at the end of a collapsed block with nothing shown after it does nothing', () => {
    const ed = build([
      [A, 0, 'ab'],
      [B, 1, 'b'],
    ])
    caret(ed, 0, 0)
    toggle(ed, A)
    caret(ed, 0, 2)

    expect(press(ed, 'Delete')).toBe(true)

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [B, 1, 'b'],
    ])
    expect(hidden(ed)).toEqual([B])
  })

  it('the block menu’s Merge on the block after what a collapsed block hides joins the collapsed block too', () => {
    const ed = build(ROWS)
    caret(ed, 0, 0)
    toggle(ed, A)

    expect(canMerge(ed.state, C)).toBe(true)
    expect(mergeBlock(C)(ed.state, ed.view.dispatch, ed.view)).toBe(true)

    expect(rowsOf(ed.state.doc)[0]).toEqual([A, 0, 'abc'])
    expect(hidden(ed)).toEqual([])
  })
})
