/**
 * Page mode's continuous save: what reaches the block commands, in
 * what order, and what the backend holds after it (`FakeBackend`, which
 * refuses what the real commands refuse).
 */

import type { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { computeContentDelta } from '@/editor/content-delta'
import { pasteForms } from '@/editor/extensions/copy-forms'
import {
  blockId,
  caret,
  FakeBackend,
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
  createSaveState,
  noteCommitted,
  type PageSaveState,
  type SaveResult,
  savePage,
} from '@/editor/page-mode/page-save'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'

vi.mock('@/editor/content-delta', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/editor/content-delta')>()
  return { ...actual, computeContentDelta: vi.fn(actual.computeContentDelta) }
})

const A = blockId(1)
const B = blockId(2)
const C = blockId(3)
const D = blockId(4)
const NEW_1 = '01NEW000000000000000000001'
const NEW_2 = '01NEW000000000000000000002'
const NEW_3 = '01NEW000000000000000000003'

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
})

interface Page {
  ed: Editor
  backend: FakeBackend
  state: PageSaveState
  save: () => Promise<unknown>
}

function open(rows: Row[]): Page {
  const ed = openPage(rows)
  editor = ed
  const backend = new FakeBackend(rows)
  const state = createSaveState(PAGE, treeRows(rows), ed.state.doc)
  const save = async () => (await savePage(ed.state.doc, state, backend)).error
  return { ed, backend, state, save }
}

/** Cut the selection `from`–`to` through the view, as Ctrl+X does; resolves the clipboard's HTML. */
function cut(ed: Editor, from: number, to: number): string {
  ed.commands.setTextSelection({ from, to })
  const data = new DataTransfer()
  ed.view.dom.dispatchEvent(
    new ClipboardEvent('cut', { clipboardData: data, bubbles: true, cancelable: true }),
  )
  return data.getData('text/html')
}

describe('what a save writes', () => {
  it('writes nothing on open, nor for a block that changed only how the serialiser would write it (#711)', async () => {
    const { ed, backend, state, save } = open([
      [A, 0, '_em_ and 3. item'],
      [B, 0, 'plain'],
    ])
    await save()
    caret(ed, 1, 0)
    press(ed, 'Tab')
    press(ed, 'Tab', { shiftKey: true })
    caret(ed, 0, 0)
    press(ed, 'Tab')

    await save()

    expect(backend.calls).toEqual([])
    expect(state.writes).toBe(0)
    expect(backend.live()).toEqual([
      [A, 0, '_em_ and 3. item'],
      [B, 0, 'plain'],
    ])
  })

  it('compares only the block typed in, and writes only it', async () => {
    const rows: Row[] = Array.from({ length: 50 }, (_, i) => [blockId(i + 1), 0, `block ${i}`])
    const { ed, backend, save } = open(rows)
    caret(ed, 20, 0)
    type(ed, 'x')
    vi.mocked(computeContentDelta).mockClear()

    await save()

    expect(vi.mocked(computeContentDelta)).toHaveBeenCalledTimes(1)
    expect(backend.calls).toEqual([`edit ${blockId(21)}`])
    expect(backend.live()[20]).toEqual([blockId(21), 0, 'xblock 20'])
  })

  it('sends the text it last knew a block held, so an edit made elsewhere since is kept (#6533)', async () => {
    const { ed, backend, save } = open([[A, 0, 'alpha']])
    await backend.edit(A, 'Peer: alpha')
    caret(ed, 0, 5)
    type(ed, '!')

    await save()

    expect(backend.live()).toEqual([[A, 0, 'Peer: alpha!']])
    // The next save starts from what this one sent.
    type(ed, '?')
    await save()
    expect(backend.live()).toEqual([[A, 0, 'Peer: alpha!?']])
  })

  it('keeps the column alignment of a table edited in a cell (#6277)', async () => {
    const delimiter = '| :--- | ---: | :---: | --- |'
    const { ed, backend, save } = open([
      [A, 0, `| a | b | c | d |\n${delimiter}\n| tae | 2 | 3 | 4 |`],
    ])
    let typo = -1
    ed.state.doc.descendants((node, pos) => {
      if (node.text === 'tae') typo = pos
    })
    ed.commands.insertContentAt({ from: typo + 1, to: typo + 3 }, 'ea')

    await save()

    expect(backend.live()).toEqual([[A, 0, `| a | b | c | d |\n${delimiter}\n| tea | 2 | 3 | 4 |`]])
  })

  it('keeps a block whose write failed unsaved, so the next save writes it', async () => {
    const { ed, backend, save } = open([[A, 0, 'foo']])
    caret(ed, 0, 3)
    type(ed, '!')
    backend.failing = (kind) => kind === 'edit'

    expect(await save()).toBeInstanceOf(Error)
    expect(backend.live()).toEqual([[A, 0, 'foo']])

    backend.reset()
    await save()

    expect(backend.calls).toEqual([`edit ${A}`])
    expect(backend.live()).toEqual([[A, 0, 'foo!']])
  })

  it('writes a block named for a retry though it reads as saved, once', async () => {
    const { backend, state, save } = open([
      [A, 0, 'typed'],
      [B, 0, 'plain'],
    ])
    state.retry.add(A)

    await save()

    // The text it is rebased from is the caller's to send (`commandsApi.edit`).
    expect(backend.calls).toEqual([`edit ${A}`])
    backend.reset()
    await save()
    expect(backend.calls).toEqual([])
  })

  it('counts its writes, names the blocks whose text it wrote, and says whether one changed the page’s shape', async () => {
    const { ed, backend, state } = open([[A, 0, 'foo']])
    caret(ed, 0, 3)
    type(ed, '!')
    const edit = await savePage(ed.state.doc, state, backend)
    expect([state.writes, edit.structural, [...edit.edited]]).toEqual([1, false, [A]])

    press(ed, 'Enter')
    type(ed, 'new')
    const create = await savePage(ed.state.doc, state, backend)

    expect([state.writes, create.structural, [...create.edited]]).toEqual([2, true, []])
  })

  // A reread begun before a commit is stale (`writes`); one after it takes its texts in, in order.
  it('counts a commit as a write, and keeps its texts after those of the commit before', () => {
    const { state } = open([[A, 0, 'foo #a #b']])

    noteCommitted(state, A, ['foo #a #[B]'])
    noteCommitted(state, A, ['foo #[A] #[B]', 'foo'])
    noteCommitted(state, B, ['a block deleted since'])

    expect(state.saved.get(A)?.committed).toEqual(['foo #a #[B]', 'foo #[A] #[B]', 'foo'])
    expect(state.saved.has(B)).toBe(false)
    expect(state.writes).toBe(3)
  })

  it('deletes a block cut with its child once: the child goes with it', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 0, 'c'],
    ])
    cut(ed, posIn(ed, 0, 0), posIn(ed, 2, 0))

    await save()

    expect(backend.calls).toEqual([`delete ${A}`])
    expect(backend.live()).toEqual([[C, 0, 'c']])
  })

  it('creates a new block only once it holds something', async () => {
    const { ed, backend, save } = open([[A, 0, 'foo']])
    caret(ed, 0, 3)
    press(ed, 'Enter')

    await save()
    expect(backend.calls).toEqual([])

    type(ed, 'bar')
    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [NEW_1, 0, 'bar'],
    ])
  })

  it('creates an empty block that holds a block, before moving that block under it', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
    ])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    caret(ed, 2, 0)
    press(ed, 'Tab')

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`, `move ${B}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [NEW_1, 0, ''],
      [B, 1, 'bar'],
    ])
  })

  it('creates a block under a parent created in the same save', async () => {
    const { ed, backend, save } = open([[A, 0, 'foo']])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    type(ed, 'parent')
    press(ed, 'Enter')
    type(ed, 'child')
    press(ed, 'Tab')

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`, `create ${NEW_2}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [NEW_1, 0, 'parent'],
      [NEW_2, 1, 'child'],
    ])
  })
})

describe('the order of a save', () => {
  it('creates the half split off before it shortens the block it came from (#5272)', async () => {
    const { ed, backend, save } = open([[A, 0, 'foo bar']])
    caret(ed, 0, 3)
    press(ed, 'Enter')

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`, `edit ${A}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [NEW_1, 0, ' bar'],
    ])
  })

  it('holds back the edit of a block whose split-off half is not created, leaving it whole', async () => {
    const { ed, backend, save } = open([[A, 0, 'foo bar']])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    backend.failing = (kind) => kind === 'create'

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`])
    expect(backend.live()).toEqual([[A, 0, 'foo bar']])
  })

  it('holds it back with both halves typed in since the split', async () => {
    const { ed, backend, save } = open([[A, 0, 'foo bar']])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    type(ed, 'X')
    caret(ed, 0, 0)
    type(ed, 'Z')
    backend.failing = (kind) => kind === 'create'

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`])
    expect(backend.live()).toEqual([[A, 0, 'foo bar']])
  })

  it('holds back the edit of a child whose split-off half is outdented and not created', async () => {
    const { ed, backend, save } = open([
      [A, 0, 's'],
      [B, 1, 'foo bar'],
    ])
    caret(ed, 1, 3)
    press(ed, 'Enter')
    press(ed, 'Tab', { shiftKey: true })
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 's'],
      [B, 1, 'foo'],
      [NEW_1, 0, ' bar'],
    ])
    backend.failing = (kind) => kind === 'create'

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`])
    expect(backend.live()).toEqual([
      [A, 0, 's'],
      [B, 1, 'foo bar'],
    ])
  })

  it('moves the children of a joined block out before it deletes the block', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')

    await save()

    expect(backend.calls).toEqual([`move ${C}`, `edit ${A}`, `delete ${B}`])
    expect(backend.live()).toEqual([
      [A, 0, 'ab'],
      [C, 1, 'c'],
    ])
  })

  it('keeps back the delete a failed move was to take a child out from under, and no other', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [D, 0, 'd'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 2, 0) - 2, ed.state.doc.content.size))
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [C, 1, 'c'],
    ])
    backend.failing = (kind) => kind === 'move'

    await save()

    expect(backend.calls).toEqual([`move ${C}`, `edit ${A}`, `delete ${D}`])
    expect(backend.live()).toEqual([
      [A, 0, 'ab'],
      [B, 0, 'b'],
      [C, 1, 'c'],
    ])
  })
})

describe('when the backend refuses', () => {
  it('holds back the delete of a block joined into one whose edit fails, and no other', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
      [C, 0, 'baz'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 1, 0) - 2, ed.state.doc.content.size))
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'foobar']])
    backend.failing = (kind) => kind === 'edit'

    expect(await save()).toBeInstanceOf(Error)

    expect(backend.calls).toEqual([`edit ${A}`, `delete ${C}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
    ])
  })

  it('a new block it refuses holds back only what needs it: the blocks under it and its own text', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'alpha'],
      [B, 0, 'beta'],
      [C, 0, 'gamma'],
    ])
    // A new block the backend refuses (a pasted link to another space's page), a block under it,
    // and one after it.
    caret(ed, 0, 5)
    press(ed, 'Enter')
    type(ed, 'REFUSED')
    press(ed, 'Enter')
    type(ed, 'under')
    press(ed, 'Tab')
    press(ed, 'Enter')
    press(ed, 'Tab', { shiftKey: true })
    type(ed, 'next')
    // Typing added inside the block before it, an edit and a delete elsewhere.
    caret(ed, 0, 2)
    type(ed, 'X')
    caret(ed, 4, 4)
    type(ed, ' one')
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 5, 0) - 2, ed.state.doc.content.size))
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alXpha'],
      [NEW_1, 0, 'REFUSED'],
      [NEW_2, 1, 'under'],
      [NEW_3, 0, 'next'],
      [B, 0, 'beta one'],
    ])
    backend.failing = (kind, id) => kind === 'create' && id === NEW_1

    expect(await save()).toBeInstanceOf(Error)

    expect(backend.calls).toEqual([
      `create ${NEW_1}`,
      `create ${NEW_3}`,
      `edit ${A}`,
      `edit ${B}`,
      `delete ${C}`,
    ])
    expect(backend.live()).toEqual([
      [A, 0, 'alXpha'],
      [NEW_3, 0, 'next'],
      [B, 0, 'beta one'],
    ])
  })

  it('holds back the delete of a block joined into a new block it refuses', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'alpha'],
      [B, 0, 'bravo'],
    ])
    caret(ed, 0, 5)
    press(ed, 'Enter')
    type(ed, 'new ')
    caret(ed, 2, 0)
    press(ed, 'Backspace')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'alpha'],
      [NEW_1, 0, 'new bravo'],
    ])
    backend.failing = (kind) => kind === 'create'

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`])
    expect(backend.live()).toEqual([
      [A, 0, 'alpha'],
      [B, 0, 'bravo'],
    ])
  })

  it('holds back the delete of a block with a joined block under it, which the delete would take along, and no other', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 1, 'child'],
      [C, 0, 'zzz'],
    ])
    caret(ed, 0, 1)
    press(ed, 'Enter')
    type(ed, 'x')
    caret(ed, 2, 0)
    press(ed, 'Backspace')
    // A goes, with the child that joined the new block; so does C.
    ed.view.dispatch(ed.state.tr.delete(0, posIn(ed, 1, 0) - 2))
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 1, 0) - 2, ed.state.doc.content.size))
    expect(rowsOf(ed.state.doc)).toEqual([[NEW_1, 0, 'xchild']])
    backend.failing = (kind) => kind === 'create'

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`, `delete ${C}`])
    expect(backend.live()).toEqual([
      [A, 0, 'a'],
      [B, 1, 'child'],
    ])
  })

  it('stops with an error when a restore does not bring the block back, and tries it once', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    await save()
    backend.reset()
    backend.restore = (id) => {
      backend.calls.push(`restore ${id}`)
      return Promise.resolve([])
    }
    ed.commands.undo()

    const error = await save()

    expect(String(error)).toContain(`restoring block ${B} did not bring it back`)
    expect(backend.calls).toEqual([`restore ${B}`, 'tree'])
  })
})

describe('structure', () => {
  it('Tab moves a block under the one before it, and Shift+Tab moves it back after it', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Tab')
    await save()
    expect(backend.live()).toEqual([
      [A, 0, 'a'],
      [B, 1, 'b'],
      [C, 0, 'c'],
    ])

    backend.reset()
    press(ed, 'Tab', { shiftKey: true })
    await save()

    expect(backend.calls).toEqual([`move ${B}`])
    expect(backend.live()).toEqual([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
    ])
  })

  it('places a block created after a delete among the siblings left', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
    ])
    // Deleting from A's start to B's start leaves B, so the deleted block comes first.
    ed.commands.setTextSelection({ from: posIn(ed, 0, 0), to: posIn(ed, 1, 0) })
    press(ed, 'Backspace')
    await save()
    expect(backend.live()).toEqual([
      [B, 0, 'b'],
      [C, 0, 'c'],
    ])

    caret(ed, 0, 1)
    press(ed, 'Enter')
    type(ed, 'new')
    await save()

    expect(backend.live()).toEqual([
      [B, 0, 'b'],
      [NEW_1, 0, 'new'],
      [C, 0, 'c'],
    ])
  })

  it('after each save, holds the backend’s tree, so the next save writes nothing', async () => {
    const { ed, backend, state, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
      [D, 0, 'd'],
    ])
    const mirror = (): Array<[string, number]> => {
      const rows: Array<[string, number]> = []
      const walk = (parentId: string, depth: number): void => {
        for (const id of state.tree.children.get(parentId) ?? []) {
          rows.push([id, depth])
          walk(id, depth + 1)
        }
      }
      walk(PAGE, 0)
      return rows
    }
    const backendTree = () => backend.live().map(([id, depth]) => [id, depth])
    const savedAndHeld = async () => {
      await save()
      expect(mirror()).toEqual(backendTree())
      backend.calls.length = 0
      await save()
      expect(backend.calls).toEqual([])
    }

    caret(ed, 0, 1)
    press(ed, 'Enter')
    type(ed, 'new')
    await savedAndHeld()

    // A cut and pasted after C moves it forward among its siblings.
    const html = cut(ed, posIn(ed, 0, 0), posIn(ed, 1, 0))
    caret(ed, 3, 0)
    pasteForms(ed.view, '', html)
    await savedAndHeld()

    expect(backend.live()).toEqual([
      [NEW_1, 0, 'new'],
      [B, 0, 'b'],
      [C, 0, 'c'],
      [A, 0, 'a'],
      [D, 0, 'd'],
    ])
  })

  it('creates the blocks a paste of paragraphs brings, in their order', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    caret(ed, 0, 1)
    ed.view.pasteHTML('<p>x</p><p>y</p><p>z</p>')

    await save()

    expect(backend.calls).toEqual([`create ${NEW_1}`, `create ${NEW_2}`, `edit ${A}`])
    expect(backend.live()).toEqual([
      [A, 0, 'ax'],
      [NEW_1, 0, 'y'],
      [NEW_2, 0, 'z'],
      [B, 0, 'b'],
    ])
  })

  it('moves two blocks cut and pasted together, in their order', async () => {
    const E = blockId(5)
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
      [D, 0, 'd'],
      [E, 0, 'e'],
    ])
    const html = cut(ed, posIn(ed, 0, 0), posIn(ed, 2, 0))
    caret(ed, 2, 0)
    pasteForms(ed.view, '', html)

    await save()

    expect(backend.live()).toEqual([
      [C, 0, 'c'],
      [D, 0, 'd'],
      [A, 0, 'a'],
      [B, 0, 'b'],
      [E, 0, 'e'],
    ])
  })

  it('brings back a block an undo restores by its id, never by creating it again', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
      [C, 1, 'child'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    await save()
    expect(backend.live()).toEqual([[A, 0, 'foobarchild']])

    backend.reset()
    ed.commands.undo()
    await save()
    // The restore of C brought back B, its deleted parent, which the page no longer shows.
    expect(backend.calls).toEqual([`restore ${C}`, 'tree', `move ${C}`, `edit ${A}`, `delete ${B}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foobar'],
      [C, 1, 'child'],
    ])

    backend.reset()
    ed.commands.undo()
    await save()

    expect(backend.calls).toEqual([`restore ${B}`, 'tree', `move ${C}`, `edit ${A}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
      [C, 1, 'child'],
    ])
  })

  it('takes a restored block out of the new block a peer moved it into, and leaves that block', async () => {
    const X = blockId(8)
    const Y = blockId(9)
    const { ed, backend, save } = open([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
    ])
    caret(ed, 1, 0)
    press(ed, 'Backspace')
    await save()
    // The peer moved B before the delete reached it: B is deleted where it sits now.
    const deleted = backend.blocks.get(B)
    if (!deleted) throw new Error('the backend holds no B')
    const { deletedAt } = deleted
    await backend.create(X, PAGE, 1, 'peer')
    deleted.deletedAt = null
    await backend.move(B, X, 0)
    deleted.deletedAt = deletedAt
    await backend.create(Y, X, 0, 'under it')

    backend.reset()
    ed.commands.undo()
    await save()

    expect(backend.calls).toEqual([`restore ${B}`, 'tree', `move ${B}`, `edit ${A}`])
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
      [X, 0, 'peer'],
      [Y, 1, 'under it'],
    ])
  })
})

describe('batches', () => {
  /** What a save left: the state, less the nodes, and its result. */
  function outcome(state: PageSaveState, result: SaveResult) {
    return {
      saved: [...state.saved].map(([id, saved]) => [id, saved.markdown]),
      children: [...state.tree.children].filter(([, ids]) => ids.length > 0),
      parentOf: [...state.tree.parentOf],
      deleted: [...state.deletedAt.keys()],
      writes: state.writes,
      refs: result.refs,
      structural: result.structural,
      edited: [...result.edited],
      error: result.error,
    }
  }

  /** The same edit on two copies of `rows`: one saved in batches, one a write at a time. */
  async function bothWays(rows: Row[], edit: (ed: Editor) => void) {
    const batched = open(rows)
    const single = open(rows)
    single.backend.createBatch = () => Promise.reject(new Error('no batch here'))
    single.backend.removeBatch = () => Promise.reject(new Error('no batch here'))
    edit(batched.ed)
    edit(single.ed)
    const results = [
      await savePage(batched.ed.state.doc, batched.state, batched.backend),
      await savePage(single.ed.state.doc, single.state, single.backend),
    ] as const
    editor = null
    batched.ed.destroy()
    single.ed.destroy()
    return { batched, single, results }
  }

  it('sends the creates of a save as one batch, a child under a block it creates too, and leaves the state the creates one at a time leave', async () => {
    const { batched, single, results } = await bothWays([[A, 0, 'foo']], (ed) => {
      caret(ed, 0, 3)
      press(ed, 'Enter')
      type(ed, 'parent')
      press(ed, 'Enter')
      type(ed, 'child')
      press(ed, 'Tab')
      press(ed, 'Enter')
      press(ed, 'Tab', { shiftKey: true })
      type(ed, 'next')
    })

    expect(batched.backend.batches).toEqual([`create ${NEW_1} ${NEW_2} ${NEW_3}`])
    expect(batched.backend.live()).toEqual([
      [A, 0, 'foo'],
      [NEW_1, 0, 'parent'],
      [NEW_2, 1, 'child'],
      [NEW_3, 0, 'next'],
    ])
    expect(single.backend.live()).toEqual(batched.backend.live())
    expect(outcome(batched.state, results[0])).toEqual(outcome(single.state, results[1]))
    expect(batched.state.writes).toBe(3)
  })

  it('sends the deletes of a save as one batch, with one `deleted_at` an undo restores each by', async () => {
    const rows: Row[] = [
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [D, 0, 'd'],
    ]
    const { batched, single, results } = await bothWays(rows, (ed) => {
      ed.view.dispatch(ed.state.tr.delete(posIn(ed, 1, 0) - 2, ed.state.doc.content.size))
    })

    expect(batched.backend.batches).toEqual([`delete ${B} ${D}`])
    expect(batched.backend.live()).toEqual([[A, 0, 'a']])
    expect(outcome(batched.state, results[0])).toEqual(outcome(single.state, results[1]))
    const [deletedAt] = batched.state.deletedAt.values()
    expect([...batched.state.deletedAt]).toEqual([
      [B, deletedAt],
      [C, deletedAt],
      [D, deletedAt],
    ])
  })

  it('restores each block of a batch delete by its id when an undo brings them back', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [D, 0, 'd'],
    ])
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 1, 0) - 2, ed.state.doc.content.size))
    await save()
    backend.reset()

    ed.commands.undo()
    expect(await save()).toBeUndefined()

    expect(backend.calls).toEqual([`restore ${B}`, 'tree', `restore ${D}`, 'tree'])
    expect(backend.live()).toEqual([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 1, 'c'],
      [D, 0, 'd'],
    ])
  })

  it('sends a refused create batch a write at a time, which holds back only the create refused', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { ed, backend, save } = open([[A, 0, 'foo']])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    type(ed, 'one')
    press(ed, 'Enter')
    type(ed, 'REFUSED')
    press(ed, 'Enter')
    type(ed, 'three')
    backend.failing = (kind, id) => kind === 'create' && id === NEW_2

    const error = await save()

    expect(error).toEqual(new Error(`refused: create ${NEW_2}`))
    expect(backend.batches).toEqual([`create ${NEW_1} ${NEW_2} ${NEW_3}`])
    expect(backend.calls).toEqual([`create ${NEW_1}`, `create ${NEW_2}`, `create ${NEW_3}`])
    expect(warn).toHaveBeenCalledWith(
      'savePage',
      'A batch write was refused; sending it a write at a time',
      { count: 3 },
      new Error(`refused: create ${NEW_2}`),
    )
    expect(backend.live()).toEqual([
      [A, 0, 'foo'],
      [NEW_1, 0, 'one'],
      [NEW_3, 0, 'three'],
    ])
  })

  it('sends a refused delete batch a write at a time, which keeps only the block refused', async () => {
    const { ed, backend, state, save } = open([
      [A, 0, 'a'],
      [B, 0, 'b'],
      [C, 0, 'c'],
      [D, 0, 'd'],
    ])
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 1, 0) - 2, ed.state.doc.content.size))
    backend.failing = (kind, id) => kind === 'delete' && id === C

    const error = await save()

    expect(error).toEqual(new Error(`refused: delete ${C}`))
    expect(backend.batches).toEqual([`delete ${B} ${C} ${D}`])
    expect(backend.calls).toEqual([`delete ${B}`, `delete ${C}`, `delete ${D}`])
    expect(backend.live()).toEqual([
      [A, 0, 'a'],
      [C, 0, 'c'],
    ])
    expect([...state.saved.keys()]).toEqual([A, C])
  })

  it('sends a delete of more blocks than one batch takes in batches of the cap', async () => {
    const rows: Row[] = Array.from({ length: MAX_BATCH_BLOCK_IDS + 3 }, (_, i) => [
      blockId(i + 1),
      0,
      `block ${i}`,
    ])
    const { ed, backend, save } = open(rows)
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 1, 0) - 2, ed.state.doc.content.size))

    expect(await save()).toBeUndefined()

    expect(backend.batches.map((batch) => batch.split(' ').length - 1)).toEqual([
      MAX_BATCH_BLOCK_IDS,
      2,
    ])
    expect(backend.live()).toEqual([rows[0]])
  })

  it('sends a lone create or delete by its own command', async () => {
    const { ed, backend, save } = open([
      [A, 0, 'foo'],
      [B, 0, 'bar'],
    ])
    caret(ed, 0, 3)
    press(ed, 'Enter')
    type(ed, 'new')
    await save()
    ed.view.dispatch(ed.state.tr.delete(posIn(ed, 2, 0) - 2, ed.state.doc.content.size))
    await save()

    expect(backend.batches).toEqual([])
    expect(backend.calls).toEqual([`create ${NEW_1}`, `delete ${B}`])
  })
})
