/**
 * Page mode after a change made elsewhere: a block changed elsewhere
 * is patched in when page mode holds no unsaved edit of it, outside undo
 * history and with the cursor mapped, and one with an unsaved edit keeps the
 * local text; blocks created, moved and deleted elsewhere are patched in by id,
 * and a block deleted elsewhere while edited here is kept as a new block.
 */

import type { Editor, JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { pasteForms } from '@/editor/extensions/copy-forms'
import {
  blockId,
  caret,
  FakeBackend,
  idMinter,
  idsOf,
  openPage,
  PAGE,
  posIn,
  press,
  type Row,
  rowsOf,
  treeRows,
  type,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { REKEYED } from '@/editor/page-mode/page-document'
import { makeRoom } from '@/editor/page-mode/page-paste'
import {
  createSaveState,
  noteCommitted,
  type PageSaveState,
  savePage,
} from '@/editor/page-mode/page-save'
import { applyRemote } from '@/editor/page-mode/remote-patch'

const A = blockId(1)
const B = blockId(2)
const C = blockId(3)
const X = blockId(9)
const KEPT_1 = '01KEPT00000000000000000001'

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
})

interface Page {
  ed: Editor
  backend: FakeBackend
  state: PageSaveState
  save: () => Promise<void>
  /** A change elsewhere, then the reread page mode patches from; resolves the blocks kept as new. */
  remote: (change: (backend: FakeBackend) => unknown) => Promise<number>
  /** A peer's edit of `id`, patched in. */
  remoteEdit: (id: string, markdown: string) => Promise<void>
}

function open(rows: Row[]): Page {
  const ed = openPage(rows)
  editor = ed
  const backend = new FakeBackend(rows)
  const state = createSaveState(PAGE, treeRows(rows), ed.state.doc)
  const mintKept = idMinter('01KEPT')
  const remote = async (change: (backend: FakeBackend) => unknown): Promise<number> => {
    await change(backend)
    return applyRemote(ed.view, state, await backend.tree(), mintKept).keptAsNew
  }
  return {
    ed,
    backend,
    state,
    save: async () => {
      await savePage(ed.state.doc, state, backend)
    },
    remote,
    remoteEdit: async (id, markdown) => {
      await remote((b) => b.edit(id, markdown))
    },
  }
}

describe('a block changed elsewhere', () => {
  it('shows the new text when page mode holds no unsaved edit of it, and saves nothing for it', async () => {
    const { ed, backend, save, remoteEdit } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])

    await remoteEdit(B, 'beta from a peer')
    backend.reset()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 0, 'beta from a peer'],
    ])
    expect(backend.calls).toEqual([])
  })

  it('keeps the local text of a block edited here and not saved yet, and the next save keeps both edits (#6533)', async () => {
    const { ed, backend, save, remoteEdit } = open([[A, 0, 'alpha']])
    caret(ed, 0, 5)
    type(ed, '!')

    await remoteEdit(A, 'alpha from a peer')
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'alpha!']])
    expect(backend.live()).toEqual([[A, 0, 'alpha from a peer!']])
  })

  it('shows the new text when the only change here moved the block, and saves the move', async () => {
    const { ed, backend, save, remoteEdit } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Tab')

    await remoteEdit(B, 'beta from a peer')
    backend.reset()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 1, 'beta from a peer'],
    ])
    expect(backend.calls).toEqual([`move ${B}`])
    expect(backend.live()).toEqual([
      [A, 0, 'alpha'],
      [B, 1, 'beta from a peer'],
    ])
  })

  it('is patched again after its edit here was saved', async () => {
    const { ed, save, remoteEdit } = open([[A, 0, 'alpha']])
    caret(ed, 0, 5)
    type(ed, '!')
    await save()

    await remoteEdit(A, 'alpha! and more')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'alpha! and more']])
  })

  it('stays out of undo history: Ctrl+Z takes back the local edit, not the remote one', async () => {
    const { ed, save, remoteEdit } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 0, 5)
    type(ed, '!')
    await save()
    await remoteEdit(B, 'beta from a peer')

    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 0, 'beta from a peer'],
    ])
  })

  it('keeps the cursor on the same text when the change is before it in the block', async () => {
    const { ed, remoteEdit } = open([[A, 0, 'one two three']])
    caret(ed, 0, 8)

    await remoteEdit(A, 'one 2 three')

    expect(ed.state.selection.from).toBe(posIn(ed, 0, 6))
    expect(ed.state.doc.textBetween(ed.state.selection.from, posIn(ed, 0, 11))).toBe('three')
  })

  // A peer's edit that repeats characters makes the old and new content diff
  // against themselves (the removed or added run could sit at either end of the
  // repetition); the patch must still touch only the run, or a cursor after it
  // moves with the whole block's rewrite.
  it.each([
    ['aaa', 'aa'],
    ['aa', 'aaa'],
    ['abab', 'ab'],
    ['xyyz', 'xyz'],
    ['**aa**a', '**a**a'],
  ])('patches %j to %j and keeps a cursor after the edit on the same text', async (a, b) => {
    const { ed, remoteEdit } = open([[A, 0, `${a} tail`]])
    const blockEnd = posIn(ed, 0, ed.state.doc.child(0).textContent.length)
    ed.commands.setTextSelection(blockEnd - 2)

    await remoteEdit(A, `${b} tail`)

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, `${b} tail`]])
    const newEnd = posIn(ed, 0, ed.state.doc.child(0).textContent.length)
    expect(ed.state.doc.textBetween(ed.state.selection.from, newEnd)).toBe('il')
  })

  // A diff that starts inside a table cell and ends past the table does not fit
  // as a slice; the block is rewritten whole, so the peer's content still shows.
  it.each([
    [
      'a table cell changed and a paragraph added after the table',
      '| a |\n| --- |',
      '| c |\n| --- |\n\nz',
    ],
    [
      'a table that gained a column, the rule and quote after it gone',
      '| a |\n| --- |\n\n---\n\n> ',
      '| a | b |\n| --- | --- |\n\n',
    ],
  ])('shows %s', async (_name, before, after) => {
    const { ed, remoteEdit } = open([[A, 0, before]])

    await remoteEdit(A, after)

    const expected = openPage([[A, 0, after]])
    expect(ed.state.doc.toJSON()).toEqual(expected.state.doc.toJSON())
    expected.destroy()
  })

  it('keeps a whole-page selection when a peer only edited text', async () => {
    const { ed, remoteEdit } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    ed.commands.selectAll()

    await remoteEdit(B, 'beta from a peer')

    expect(ed.state.selection.toJSON()).toEqual({ type: 'all' })
  })

  it('leaves a block be when a peer rewrote its markdown into the same content', async () => {
    const { ed, remoteEdit } = open([[A, 0, 'alpha *beta*']])

    await remoteEdit(A, 'alpha _beta_')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'alpha *beta*']])
  })

  it('keeps the local text of a block edited here when only another block was changed elsewhere', async () => {
    const { ed, backend, save, remoteEdit } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 0, 5)
    type(ed, '!')

    await remoteEdit(B, 'beta from a peer')
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha!'],
      [B, 0, 'beta from a peer'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('empties a block whose content the backend now holds as none', async () => {
    const { ed, state } = open([[A, 0, 'alpha']])

    applyRemote(ed.view, state, [{ id: A, parent_id: PAGE, content: null }], idMinter('01KEPT'))

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '']])
  })

  // The cursor keeps its place in the text it was in whichever blocks move around it.
  it.each([
    ['a block moved to the end, before it', 3, (b: FakeBackend) => b.move(B, PAGE, 2)],
    ['the block moved to the front', 3, (b: FakeBackend) => b.move(X, PAGE, 0)],
    ['a block created before it', 3, (b: FakeBackend) => b.create(blockId(7), PAGE, 0, 'new')],
  ])('keeps the cursor on the same text with %s', async (_name, index, change) => {
    const { ed, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
      [X, 0, 'last'],
    ])
    caret(ed, index, 2)

    await remote(change)

    const { $from } = ed.state.selection
    expect($from.parent.textContent).toBe('last')
    expect($from.parentOffset).toBe(2)
  })

  it('patches the text of a block after one deleted elsewhere in the same change', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])

    await remote(async (b) => {
      await b.remove(A)
      await b.edit(C, 'gamma from a peer')
    })
    backend.reset()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [B, 0, 'beta'],
      [C, 0, 'gamma from a peer'],
    ])
    expect(backend.calls).toEqual([])
  })

  it('shows a block moved to the front of the page at the top level', async () => {
    const { ed, remote } = open([
      [A, 0, 'alpha'],
      [B, 1, 'beta'],
      [X, 0, 'last'],
    ])

    await remote((b) => b.move(X, PAGE, 0))

    expect(rowsOf(ed.state.doc)).toEqual([
      [X, 0, 'last'],
      [A, 0, 'alpha'],
      [B, 1, 'beta'],
    ])
  })
})

// A commit writes what was typed as a property, a tag or a task without its text, and the reread
// after it takes that text out of the document, outside the history the typing is in.
describe('an undo of a line a commit took off', () => {
  const HOME = 'context:: home'
  const BREAK: JSONContent = { type: 'hardBreak' }
  const BOLD: JSONContent = { type: 'text', text: 'x', marks: [{ type: 'bold' }] }
  const words = (text: string): JSONContent => ({ type: 'text', text })
  const step = (ed: Editor) => ed.view.dispatch(closeHistory(ed.state.tr))

  /** Save what was typed, then write `A` as the last of `texts`, one change after the other. */
  async function commit(page: Page, ...texts: string[]): Promise<void> {
    await page.save()
    const markdown = texts.at(-1) as string
    await page.remote(async (backend) => {
      await backend.edit(A, markdown)
      noteCommitted(page.state, A, texts)
    })
    expect(rowsOf(page.ed.state.doc)).toEqual([[A, 0, markdown]])
  }

  // Each line and the text beside it share a letter, which either could give up.
  it.each<[string, string, number, JSONContent[]]>([
    ['over', 'call mum', 0, [words(HOME), BREAK]],
    ['under', 'banana', 6, [BREAK, words('assignee:: a')]],
  ])('%s the text takes no letter of the text', async (_, text, offset, line) => {
    const page = open([[A, 0, text]])
    page.ed.commands.insertContentAt(posIn(page.ed, 0, offset), line)

    await commit(page, text)
    page.ed.commands.undo()

    expect(rowsOf(page.ed.state.doc)).toEqual([[A, 0, text]])
  })

  // The line reads the same taken off with the break before it or after it: the one typed goes.
  it.each<[string, number, JSONContent[]]>([
    ['at the start of the line below', 4, [words(HOME), BREAK]],
    ['at the end of the line above', 3, [BREAK, words(HOME)]],
  ])('typed %s joins no lines', async (_, offset, line) => {
    const page = open([[A, 0, 'one\ncall mum']])
    page.ed.commands.insertContentAt(posIn(page.ed, 0, offset), line)
    step(page.ed)
    page.ed.commands.insertContentAt(posIn(page.ed, 0, 0), '#new ')

    await commit(page, `one\n${HOME}\ncall mum`, 'one\ncall mum')
    page.ed.commands.undo()
    page.ed.commands.undo()

    expect(rowsOf(page.ed.state.doc)).toEqual([[A, 0, 'one\ncall mum']])
  })

  it('goes with the line it was typed before, and joins no lines', async () => {
    const page = open([[A, 0, 'one\ncall mum']])
    const ASSIGNEE = 'assignee:: a'
    for (const text of [ASSIGNEE, HOME]) {
      page.ed.commands.insertContentAt(posIn(page.ed, 0, 4), [words(text), BREAK])
      step(page.ed)
    }

    await commit(page, `one\n${HOME}\n${ASSIGNEE}\ncall mum`, 'one\ncall mum')
    page.ed.commands.undo()
    page.ed.commands.undo()

    expect(rowsOf(page.ed.state.doc)).toEqual([[A, 0, 'one\ncall mum']])
  })

  it('that was there when the page opened leaves the lines around it as they were', async () => {
    const page = open([[A, 0, `one\n${HOME}\ncall mum`]])
    page.ed.commands.insertContentAt(posIn(page.ed, 0, 3), '!')

    await commit(page, 'one!\ncall mum')
    page.ed.commands.undo()

    expect(rowsOf(page.ed.state.doc)).toEqual([[A, 0, 'one\ncall mum']])
  })

  // The line was there before the typing, so the break typed next to it is the one to keep.
  it.each<[string, string, number, JSONContent[], string, string]>([
    ['above', 'one\nmilk', 8, [BREAK, words('call mum')], 'one\ncall mum', 'one'],
    [
      'with the line above it, in',
      'one\neggs\nmil',
      12,
      [words('k'), BREAK, words('call mum')],
      'one\ncall mum',
      'one',
    ],
    ['below', 'milk\neggs\ncall mum', 0, [words('one'), BREAK], 'one\ncall mum', 'call mum'],
  ])('deleted elsewhere %s what was typed leaves no empty line', async (...args) => {
    const [, text, at, typed, merged, left] = args
    const page = open([[A, 0, text]])
    page.ed.commands.insertContentAt(posIn(page.ed, 0, at), typed)

    await commit(page, merged)
    page.ed.commands.undo()

    expect(rowsOf(page.ed.state.doc)).toEqual([[A, 0, left]])
  })

  // Bold text keeps to itself where plain text runs into what follows it, so with the break gone
  // the line is still there, beside a break that is not its own.
  it.each<[string, number, JSONContent, number]>([
    ['at the start of the line below', 4, BOLD, 5],
    ['at the end of the line above', 3, BOLD, 3],
  ])('whose break was typed %s in a step of its own joins no lines', async (_, at, value, brk) => {
    const page = open([[A, 0, 'one\ncall mum']])
    page.ed.commands.insertContentAt(posIn(page.ed, 0, at), value)
    step(page.ed)
    page.ed.commands.insertContentAt(posIn(page.ed, 0, brk), BREAK)

    await commit(page, 'one\ncall mum')
    page.ed.commands.undo()

    expect(rowsOf(page.ed.state.doc)).toEqual([[A, 0, 'one\ncall mum']])
  })

  it('is looked for in the history alone: no other plugin hears of an undo', async () => {
    const page = open([[A, 0, 'one\ncall mum']])
    page.ed.commands.insertContentAt(posIn(page.ed, 0, 4), [words(HOME), BREAK])
    const heard: boolean[] = []
    page.ed.registerPlugin(
      new Plugin({
        key: new PluginKey('nothistory'),
        appendTransaction: (transactions) => {
          for (const tr of transactions) heard.push(tr.getMeta('addToHistory') !== false)
          return null
        },
      }),
    )

    await commit(page, 'one\ncall mum')

    expect(heard).toEqual([false])
  })
})

describe('blocks created, moved and deleted elsewhere', () => {
  it('a block created elsewhere shows where the backend put it, and saves nothing for it', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])

    await remote((b) => b.create(X, PAGE, 1, 'from a peer'))
    backend.reset()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [X, 0, 'from a peer'],
      [B, 0, 'beta'],
    ])
    expect(backend.calls).toEqual([])
  })

  it('a child created elsewhere goes under its parent, after the children before it', async () => {
    const { ed, remote } = open([
      [A, 0, 'alpha'],
      [B, 1, 'beta'],
      [C, 0, 'gamma'],
    ])

    await remote((b) => b.create(X, A, 1, 'x'))

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 1, 'beta'],
      [X, 1, 'x'],
      [C, 0, 'gamma'],
    ])
  })

  it('a block deleted elsewhere goes, with the blocks under it, and no save writes it', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
    ])

    const kept = await remote((b) => b.remove(B))
    backend.reset()
    await save()

    expect(kept).toBe(0)
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'alpha']])
    expect(backend.calls).toEqual([])
  })

  it('a block deleted elsewhere while edited here keeps the text, as a new block the save creates', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 1, 4)
    type(ed, ' typed')

    const kept = await remote((b) => b.remove(B))
    await save()

    expect(kept).toBe(1)
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [KEPT_1, 0, 'beta typed'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
    expect(ed.state.selection.from).toBe(posIn(ed, 1, 'beta typed'.length))
  })

  it('a block under one deleted elsewhere, edited here, is kept and the rest of the subtree goes', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
    ])
    caret(ed, 2, 5)
    type(ed, '!')

    await remote((b) => b.remove(B))
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [KEPT_1, 1, 'gamma!'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block moved out of a parent deleted in the same reload is moved here, and no save moves it back', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
    ])

    await remote(async (b) => {
      await b.move(C, PAGE, 2)
      await b.remove(B)
    })
    backend.reset()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [C, 0, 'gamma'],
    ])
    expect(backend.calls).toEqual([])
  })

  it('a block moved out of a parent deleted elsewhere while edited here is moved here, and no save moves it back', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
    ])
    caret(ed, 1, 4)
    type(ed, '!')

    await remote(async (b) => {
      await b.move(C, PAGE, 2)
      await b.remove(B)
    })
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [C, 0, 'gamma'],
      [KEPT_1, 0, 'beta!'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block moved elsewhere moves here, with the blocks under it and the cursor in it', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
      [X, 0, 'last'],
    ])
    caret(ed, 2, 2)

    await remote((b) => b.move(B, PAGE, 2))
    backend.reset()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [X, 0, 'last'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
    ])
    expect(ed.state.selection.from).toBe(posIn(ed, 3, 2))
    expect(backend.calls).toEqual([])
  })

  it('a block indented elsewhere is indented here', async () => {
    const { ed, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])

    await remote((b) => b.move(B, A, 0))

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 1, 'beta'],
    ])
  })

  it('a block moved here and elsewhere, the move here not saved yet, stays where it was moved here', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    caret(ed, 2, 0)
    press(ed, 'Tab')

    await remote((b) => b.move(C, PAGE, 0))
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block created or deleted beside a block moves no other block', async () => {
    const { ed, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])

    await remote(async (b) => {
      await b.remove(A)
      await b.create(X, PAGE, 1, 'x')
    })

    expect(rowsOf(ed.state.doc)).toEqual([
      [B, 0, 'beta'],
      [X, 0, 'x'],
      [C, 0, 'gamma'],
    ])
  })

  it('a block page mode deleted, brought back elsewhere, shows again and is not written', async () => {
    const { ed, backend, state, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    await save()
    const deletedAt = state.deletedAt.get(B) as number

    await remote((b) => b.restore(B, deletedAt))
    backend.reset()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alphabeta'],
      [B, 0, 'beta'],
    ])
    expect(backend.calls).toEqual([])
    expect(state.deletedAt.has(B)).toBe(false)
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block whose create reached the backend but was reported failed is not created again', async () => {
    const { ed, backend, save, remote } = open([[A, 0, 'alpha']])
    caret(ed, 0, 5)
    press(ed, 'Enter')
    type(ed, 'new')
    const create = backend.create
    backend.create = async (...args) => {
      await create(...args)
      throw new Error('the answer was lost')
    }
    await save()
    backend.create = create

    await remote(() => undefined)
    backend.reset()
    await save()

    expect(backend.calls).toEqual([])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block whose create was reported failed keeps Ctrl+Z, and its id when another create was refused', async () => {
    const { ed, backend, state, save } = open([[A, 0, 'alpha']])
    caret(ed, 0, 5)
    press(ed, 'Enter')
    type(ed, 'new')
    const created = idsOf(ed.state.doc)[1] as string
    const create = backend.create
    backend.create = async (...args) => {
      await create(...args)
      throw new Error('the answer was lost')
    }
    await save()
    backend.create = create

    applyRemote(ed.view, state, await backend.tree(), idMinter('01KEPT'), new Set([X]))
    backend.reset()
    await save()

    expect(idsOf(ed.state.doc)).toContain(created)
    expect(backend.calls).toEqual([])
    ed.commands.undo()
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'alpha']])
  })

  it('a block page mode deleted and undo brought back keeps its id when a create was refused', async () => {
    const { ed, backend, state, save } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    await save()
    ed.commands.undo()

    applyRemote(ed.view, state, await backend.tree(), idMinter('01KEPT'), new Set([X]))
    await save()

    expect(idsOf(ed.state.doc)).toEqual([A, B])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block deleted here and not saved yet, moved elsewhere, keeps the undo history', async () => {
    const { ed, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')

    await remote((b) => b.move(B, PAGE, 2))
    ed.commands.undo()

    expect(idsOf(ed.state.doc)).toEqual([A, B, C])
  })

  it('a block with no content in the backend, shown empty here, goes when a peer deletes it', async () => {
    const { ed, backend, state, save } = open([[A, 0, 'alpha']])
    caret(ed, 0, 5)
    press(ed, 'Enter')
    const empty = idsOf(ed.state.doc)[1] as string
    const rows = [
      { id: A, parent_id: PAGE, content: 'alpha' },
      { id: empty, parent_id: PAGE, content: null },
    ]
    applyRemote(ed.view, state, rows, idMinter('01KEPT'))

    expect(applyRemote(ed.view, state, rows.slice(0, 1), idMinter('01KEPT')).keptAsNew).toBe(0)
    await save()

    expect(idsOf(ed.state.doc)).toEqual([A])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block deleted here and not saved yet, deleted elsewhere too, stays gone', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')

    await remote((b) => b.remove(B))
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'alphabeta']])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block created elsewhere after one deleted here lands after the nearest block before it that shows', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')

    await remote((b) => b.create(X, PAGE, 2, 'from a peer'))
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alphabeta'],
      [X, 0, 'from a peer'],
      [C, 0, 'gamma'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block deleted elsewhere ends the undo history, so Ctrl+Z puts back no copy of it', async () => {
    const { ed, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 0, 5)
    type(ed, '!')

    await remote((b) => b.remove(B))
    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'alpha!']])
  })

  // The text a split took out of a block stays in the backend until the block
  // it went to is created, whatever a patch from elsewhere does in between.
  it('still holds the edit that takes text out of a block whose split-off half is not created, after a patch', async () => {
    const { ed, backend, save, remoteEdit } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    caret(ed, 0, 2)
    press(ed, 'Enter')
    backend.create = () => Promise.reject(new Error('offline'))
    await save()

    await remoteEdit(B, 'beta from a peer')
    await save()

    expect(backend.live()).toEqual([
      [A, 0, 'alpha'],
      [B, 0, 'beta from a peer'],
    ])
  })

  it('holds the same edit in a block a peer created, whose split-off half is not created', async () => {
    const { ed, backend, save, remote } = open([[A, 0, 'alpha']])
    await remote((b) => b.create(X, PAGE, 1, 'from a peer'))
    caret(ed, 1, 4)
    press(ed, 'Enter')
    backend.create = () => Promise.reject(new Error('offline'))

    await save()

    expect(backend.live()).toEqual([
      [A, 0, 'alpha'],
      [X, 0, 'from a peer'],
    ])
  })
})

it('a page emptied elsewhere leaves one new, empty block, which the save does not create', async () => {
  const { ed, backend, save, remote } = open([
    [A, 0, 'alpha'],
    [B, 0, 'beta'],
  ])

  await remote(async (b) => {
    await b.remove(A)
    await b.remove(B)
  })
  backend.reset()
  await save()

  expect(rowsOf(ed.state.doc)).toEqual([['01NEW000000000000000000001', 0, '']])
  expect(backend.calls).toEqual([])
})

describe('a peer’s change a restore’s reread read before the reload brought it in', () => {
  /** B deleted here and saved, `change` made elsewhere, then the undo's restore saved: it rereads the page. */
  async function undoneAfter(change: (backend: FakeBackend) => unknown): Promise<Page> {
    const page = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    caret(page.ed, 1, 0)
    press(page.ed, 'Backspace')
    await page.save()
    await change(page.backend)
    page.ed.commands.undo()
    await page.save()
    return page
  }

  it('a block created elsewhere shows once the reload arrives, and no save deletes it', async () => {
    const { ed, backend, save, remote } = await undoneAfter((b) => b.create(X, PAGE, 0, 'x'))

    await remote(() => {})
    backend.reset()
    await save()

    expect(backend.calls).toEqual([])
    expect(rowsOf(ed.state.doc)).toEqual([
      [X, 0, 'x'],
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block deleted elsewhere goes once the reload arrives', async () => {
    const { ed, backend, state, remote } = await undoneAfter((b) => b.remove(C))

    await remote(() => {})

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    expect(state.saved.has(C)).toBe(false)
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block moved elsewhere is not moved back by the save that restores', async () => {
    const { ed, backend, remote } = await undoneAfter((b) => b.move(C, PAGE, 0))

    expect(backend.live().map(([id]) => id)).toEqual([C, A, B])
    await remote(() => {})

    expect(rowsOf(ed.state.doc).map(([id]) => id)).toEqual([C, A, B])
  })

  it('a block deleted elsewhere and edited here since is kept as a new block', async () => {
    const { ed, backend, save, remote } = await undoneAfter((b) => b.remove(C))
    caret(ed, 2, 5)
    type(ed, '!')

    expect(await remote(() => {})).toBe(1)
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [KEPT_1, 0, 'gamma!'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a block created elsewhere, with the restored block’s parent moved under it, is left with what it holds', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 1, 'beta'],
      [C, 0, 'gamma'],
    ])
    const [first, second] = [ed.state.doc.child(0), ed.state.doc.child(1)]
    ed.view.dispatch(ed.state.tr.delete(first.nodeSize, first.nodeSize + second.nodeSize))
    await save()
    await backend.create(X, PAGE, 0, 'x')
    await backend.move(A, X, 0)
    ed.commands.undo()
    backend.reset()

    await save()

    expect(backend.calls).toEqual([`restore ${B}`, 'tree'])
    await remote(() => {})
    expect(rowsOf(ed.state.doc)).toEqual([
      [X, 0, 'x'],
      [A, 1, 'alpha'],
      [B, 2, 'beta'],
      [C, 0, 'gamma'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })
})

describe('a block moved elsewhere under one deleted here, before the reload brought it in', () => {
  /** B joined into A here, with `change` made elsewhere and no reload of it yet. */
  async function joinedAfter(change: (backend: FakeBackend) => unknown): Promise<Page> {
    const page = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    caret(page.ed, 1, 0)
    press(page.ed, 'Backspace')
    await change(page.backend)
    page.backend.reset()
    return page
  }

  it('stays in the backend: the delete waits, and the save tells of it', async () => {
    const { ed, backend, state } = await joinedAfter((b) => b.move(C, B, 0))

    const result = await savePage(ed.state.doc, state, backend)

    expect(backend.calls).toEqual([`edit ${A}`])
    expect(backend.live()).toEqual([
      [A, 0, 'alphabeta'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
    ])
    expect(result.error).toEqual(new Error(`deleting block ${B} would take one the page shows`))
    expect(result.failed).toBeNull()
  })

  it('is moved out by the save after the reload, which then deletes the block', async () => {
    const { ed, backend, save, remote } = await joinedAfter((b) => b.move(C, B, 0))
    await save()

    await remote(() => {})
    backend.reset()
    await save()

    expect(backend.calls).toEqual([`move ${C}`, `delete ${B}`])
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alphabeta'],
      [C, 0, 'gamma'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('stays too when it went under a block created elsewhere under the one deleted', async () => {
    const { ed, backend, state } = await joinedAfter(async (b) => {
      await b.create(X, B, 0, 'x')
      await b.move(C, X, 0)
    })

    await savePage(ed.state.doc, state, backend)

    expect(backend.live().map(([id]) => id)).toEqual([A, B, X, C])
  })

  it('holds back only that delete: another block deleted in the same save goes', async () => {
    const [D, E] = [blockId(4), blockId(5)]
    const page = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
      [D, 0, 'delta'],
      [E, 0, ''],
    ])
    caret(page.ed, 1, 0)
    press(page.ed, 'Backspace')
    caret(page.ed, 3, 0)
    press(page.ed, 'Backspace')
    await page.backend.move(C, B, 0)

    await page.save()

    expect(page.backend.live()).toEqual([
      [A, 0, 'alphabeta'],
      [B, 0, 'beta'],
      [C, 1, 'gamma'],
      [D, 0, 'delta'],
    ])
  })

  it('deletes nothing when the backend cannot be read, and tells why', async () => {
    const { ed, backend, state } = await joinedAfter(() => {})
    const unread = new Error('the database is busy')
    backend.liveRows = () => Promise.reject(unread)

    const result = await savePage(ed.state.doc, state, backend)

    expect(backend.calls).toEqual([`edit ${A}`])
    expect(result.error).toBe(unread)
  })

  /** B, empty, deleted here and D edited, with the edit refused. */
  function deletedBesideARefusedEdit(): Page & { D: string } {
    const D = blockId(4)
    const page = open([
      [A, 0, 'alpha'],
      [B, 0, ''],
      [C, 0, 'gamma'],
      [D, 0, 'delta'],
    ])
    caret(page.ed, 1, 0)
    press(page.ed, 'Backspace')
    caret(page.ed, 2, 5)
    type(page.ed, '!')
    page.backend.failing = (kind) => kind === 'edit'
    return { ...page, D }
  }

  it('tells the write refused before it, not the delete that waits', async () => {
    const { ed, backend, state, D } = deletedBesideARefusedEdit()
    await backend.move(C, B, 0)

    const result = await savePage(ed.state.doc, state, backend)

    expect(backend.live().map(([id]) => id)).toEqual([A, B, C, D])
    expect(result.error).toEqual(new Error(`refused: edit ${D}`))
  })

  it('tells the write refused before it, not the read that failed', async () => {
    const { ed, backend, state, D } = deletedBesideARefusedEdit()
    backend.liveRows = () => Promise.reject(new Error('the database is busy'))

    const result = await savePage(ed.state.doc, state, backend)

    expect(backend.live().map(([id]) => id)).toEqual([A, B, C, D])
    expect(result.error).toEqual(new Error(`refused: edit ${D}`))
  })

  it('reads nothing for a save that deletes nothing', async () => {
    const { ed, backend, state } = open([[A, 0, 'alpha']])
    backend.liveRows = () => Promise.reject(new Error('read'))
    caret(ed, 0, 5)
    type(ed, '!')

    const result = await savePage(ed.state.doc, state, backend)

    expect(backend.calls).toEqual([`edit ${A}`])
    expect(result.error).toBeUndefined()
  })
})

describe('what the property found', () => {
  it('a block a peer created under one deleted here, not saved yet, takes its place and survives the save', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')

    await remote((b) => b.create(X, B, 0, 'from a peer'))
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alphabeta'],
      [X, 0, 'from a peer'],
      [C, 0, 'gamma'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('an undo after a block was moved elsewhere brings back no copy of it', async () => {
    const { ed, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, 2, 0) })
    const data = new DataTransfer()
    ed.view.dom.dispatchEvent(
      new ClipboardEvent('cut', { clipboardData: data, bubbles: true, cancelable: true }),
    )
    pasteForms(ed.view, '', data.getData('text/html'))
    await save()

    await remote((b) => b.move(A, PAGE, 3))
    ed.commands.undo()
    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
      [A, 0, 'alpha'],
    ])
  })

  it('undoing a cut pasted where a block starts, after a peer created a block before it, gives each text its id back', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    // Pasted where A starts, B's text joins A's under B's id, and A's id goes.
    ed.commands.setTextSelection({ from: posIn(ed, 1, 0), to: posIn(ed, 1, 4) })
    const data = new DataTransfer()
    ed.view.dom.dispatchEvent(
      new ClipboardEvent('cut', { clipboardData: data, bubbles: true, cancelable: true }),
    )
    caret(ed, 0, 0)
    pasteForms(ed.view, '', data.getData('text/html'))
    await save()

    await remote((b) => b.create(X, PAGE, 0, 'from a peer'))
    ed.commands.undo()
    ed.commands.undo()
    await save()

    expect(rowsOf(ed.state.doc)).toEqual([
      [X, 0, 'from a peer'],
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('an undo restoring a block whose parent a peer deleted leaves that parent deleted', async () => {
    const { ed, backend, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 1, 'beta'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    await save()
    ed.commands.undo()

    await remote((b) => b.remove(A))
    await save()

    expect(backend.live().map(([id]) => id)).not.toContain(A)
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a copy pasted after a peer deleted its original, refused under that id, is saved under a new one', async () => {
    const { ed, backend, state, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 0), to: posIn(ed, 1, 4) })
    const { dom } = ed.view.serializeForClipboard(ed.state.selection.content())
    await remote((b) => b.remove(B))
    caret(ed, 0, 0)
    ed.view.pasteHTML(dom.innerHTML)
    const refused = await savePage(ed.state.doc, state, backend)
    expect(refused.failed).toMatchObject({ kind: 'create', id: B })

    const said = vi.fn()
    ed.on('transaction', ({ transaction }) => said(transaction.getMeta(REKEYED)))
    applyRemote(ed.view, state, await backend.tree(), idMinter('01KEPT'), new Set([B]))
    expect(said).toHaveBeenCalledExactlyOnceWith(new Map([[B, idsOf(ed.state.doc)[0]]]))
    await save()

    expect(idsOf(ed.state.doc)).not.toContain(B)
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('a refused create rekeys only the blocks it refused or that are still to be created, not the others', async () => {
    const { ed, backend, state, save, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 2, 0), to: posIn(ed, 2, 5) })
    const { dom } = ed.view.serializeForClipboard(ed.state.selection.content())
    await remote((b) => b.remove(C))
    caret(ed, 1, 0)
    ed.view.pasteHTML(dom.innerHTML)
    const refused = await savePage(ed.state.doc, state, backend)
    expect(refused.failed).toMatchObject({ kind: 'create', id: C })

    applyRemote(ed.view, state, await backend.tree(), idMinter('01KEPT'), new Set([C]))
    await save()

    expect(idsOf(ed.state.doc)).toContain(A)
    expect(idsOf(ed.state.doc)).not.toContain(C)
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })

  it('with a refused create, every block still to be created is saved under a new id, not one per save', async () => {
    const { ed, backend, state, remote } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    ed.commands.setTextSelection({ from: posIn(ed, 1, 0), to: posIn(ed, 2, 'gamma'.length) })
    const { dom } = ed.view.serializeForClipboard(ed.state.selection.content())
    await remote(async (b) => {
      await b.remove(B)
      await b.remove(C)
    })
    caret(ed, 0, 0)
    ed.view.pasteHTML(dom.innerHTML)
    const refused = await savePage(ed.state.doc, state, backend)
    expect(refused.failed).toMatchObject({ kind: 'create' })
    const { id } = refused.failed as { id: string }

    applyRemote(ed.view, state, await backend.tree(), idMinter('01KEPT'), new Set([id]))
    const retried = await savePage(ed.state.doc, state, backend)

    expect(retried.error).toBeUndefined()
    expect(backend.live()).toEqual(rowsOf(ed.state.doc))
  })
})

describe('a page all of whose blocks went elsewhere while others came', () => {
  it('shows those that came and nothing else', async () => {
    const { ed, remote } = open([[A, 0, 'alpha']])

    await remote(async (b) => {
      await b.remove(A)
      await b.create(X, PAGE, 0, 'from a peer')
    })

    expect(rowsOf(ed.state.doc)).toEqual([[X, 0, 'from a peer']])
  })
})

it('a block moved elsewhere moves, though a block taken out from under it here is not saved yet', async () => {
  const { ed, remote } = open([
    [A, 0, 'alpha'],
    [B, 1, 'beta'],
    [C, 0, 'gamma'],
    [X, 0, 'last'],
  ])
  caret(ed, 1, 0)
  press(ed, 'Tab', { shiftKey: true })

  await remote((b) => b.move(A, PAGE, 2))

  expect(rowsOf(ed.state.doc).map(([id, depth]) => [id, depth])).toEqual([
    [B, 0],
    [C, 0],
    [X, 0],
    [A, 0],
  ])
})

describe('the user’s own paste through the backend (#7964)', () => {
  /** Bring in what the user's paste after A `made`, `over` what made room for it. */
  async function ownPaste(
    { ed, backend, state }: Page,
    made: (backend: FakeBackend) => Promise<unknown>,
    over?: Transaction,
  ): Promise<void> {
    await made(backend)
    applyRemote(ed.view, state, await backend.tree(), idMinter('01KEPT'), undefined, { over })
  }
  const texts = (ed: Editor) => rowsOf(ed.state.doc).map(([, , markdown]) => markdown)

  it('is one undo, apart from what was typed just before it', async () => {
    const page = open([[A, 0, 'alpha']])
    const { ed } = page
    caret(ed, 0, 5)
    type(ed, '!')
    await page.save()

    await ownPaste(page, (b) => b.edit(A, 'alpha! pasted'))

    expect(texts(ed)).toEqual(['alpha! pasted'])
    ed.commands.undo()
    expect(texts(ed)).toEqual(['alpha!'])
    ed.commands.undo()
    expect(texts(ed)).toEqual(['alpha'])
  })

  it('is one undo with what made room for it', async () => {
    const page = open([[A, 0, 'alpha']])
    const { ed } = page
    ed.commands.setTextSelection({ from: posIn(ed, 0, 2), to: posIn(ed, 0, 5) })
    const room = makeRoom(ed.state.tr.deleteSelection())
    ed.view.dispatch(room)

    await ownPaste(page, (b) => b.create(X, PAGE, 1, 'pasted'), room)

    expect(texts(ed)).toEqual(['al', 'pasted'])
    ed.commands.undo()
    expect(texts(ed)).toEqual(['alpha'])
  })
})
