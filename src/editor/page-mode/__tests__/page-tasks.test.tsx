/**
 * Page mode's node view and task keys, driven without
 * `PageModeEditor`: what each block draws from the page store beside its text,
 * what its controls and keys ask for, and a typed task marker's commit. The
 * controls' commands are `PageModeEditor`'s and are tested there; here the
 * page store is `FakeTasks`, whose actions change what it holds, so a test
 * reads back what the view then draws. The marker, query and attachment parts
 * of the view are drawn here too; what they draw is tested beside their modules
 * (`page-lists`, `page-rendered`, `page-attachments`).
 *
 * Equivalent mutants, accepted (`mutation-accepted.tsv`):
 * - The `''` id a view gives a block with none (TipTap's empty document):
 *   no source holds anything under it, or under any other text in its place.
 * - The `?.` on the checkbox `showState` takes off: a state is cleared only
 *   after one was shown, which made the checkbox.
 * - The keys extension's name: nothing looks it up.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { AllSelection, NodeSelection, Selection } from '@tiptap/pm/state'
import { ReactRenderer } from '@tiptap/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { strictInvokeFallback } from '@/__tests__/helpers/invoke'
import { MockIntersectionObserver } from '@/__tests__/helpers/viewport-observer-mocks'
import {
  blockId,
  caret,
  FakeBackend,
  openPage,
  posIn,
  press,
  type Row,
  rowsOf,
  treeRows,
  type as typeText,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import {
  blockEl,
  FakeTasks,
  findIn,
  mountNodeViews,
  SCOPE,
  seedPage,
  settle,
} from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { toggleFold } from '@/editor/page-mode/page-collapse'
import { REKEYED, REMOTE_PATCH, startOf } from '@/editor/page-mode/page-document'
import { pickerOpen } from '@/editor/page-mode/page-keys'
import { PageLists } from '@/editor/page-mode/page-lists'
import { RENDERED } from '@/editor/page-mode/page-rendered'
import { createSaveState } from '@/editor/page-mode/page-save'
import { commitPageTask, leadingTask } from '@/editor/page-mode/page-tasks'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { formatFullDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { resetShortcut, setCustomShortcut } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const A = blockId(1)
const B = blockId(2)
const C = blockId(3)

const MARKER = '[data-testid="task-marker"]'
const BADGE = '[data-testid="priority-badge"]'
const ROW = '.page-block-metadata'

let teardown: (() => void) | null = null

function mount(rows: readonly Row[], tasks = new FakeTasks()) {
  const mounted = mountNodeViews(rows, tasks)
  teardown = () => {
    mounted.unmount()
    mounted.editor.destroy()
  }
  return mounted
}

const mockedInvoke = vi.mocked(invoke)

beforeEach(() => {
  vi.clearAllMocks()
  // A runtime without the observer mounts every block's controls at once.
  vi.stubGlobal('IntersectionObserver', undefined)
})

afterEach(() => {
  teardown?.()
  teardown = null
  vi.unstubAllGlobals()
})

function pressIn(editor: Editor, key: string, init: KeyboardEventInit = {}): boolean {
  let taken = false
  act(() => {
    taken = press(editor, key, init)
  })
  return taken
}

/** Where the horizontal rule after block `index`'s first paragraph starts. */
function ruleIn(editor: Editor, index: number): number {
  return posIn(editor, index, 0) - 1 + editor.state.doc.child(index).child(0).nodeSize
}

/** The backend for a preview's byte read, and nothing else. */
const readsAttachmentBytes = (cmd: string): Promise<unknown> =>
  cmd === 'read_attachment' ? Promise.resolve([104, 105]) : strictInvokeFallback(cmd)

const listStyle = (value: string): PropertyRow[] => [
  {
    key: 'listStyle',
    value_text: value,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  },
]

function attachmentOf(id: string) {
  return {
    id: `ATT${id}`,
    block_id: id,
    mime_type: 'text/plain',
    filename: 'notes.txt',
    size_bytes: 2,
    fs_path: 'notes.txt',
    created_at: 0,
    content_hash: '',
  }
}

describe('the checkbox', () => {
  it('draws block mode’s checkbox before a task’s text, outside it, with no a11y violations', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container } = mount(
      [
        [A, 0, 'buy milk'],
        [B, 0, 'plain'],
      ],
      tasks,
    )

    const block = blockEl(container, A)
    const checkbox = await findIn(block, MARKER)
    expect(checkbox).toHaveAccessibleName(`buy milk ${t('block.taskState.todo')}`)
    expect(block).toHaveAttribute('data-todo-state', 'TODO')
    expect(block).toHaveAttribute('data-page-block', '')
    expect(block).toHaveAttribute('data-depth', '0')
    // The checkbox, then the text, as block mode's row; no gutter on a block with none under it.
    expect([...block.children].map((child) => child.className)).toEqual([
      'page-block-controls',
      'page-block-content',
    ])
    expect((block.querySelector('.page-block-controls') as HTMLElement).contentEditable).toBe(
      'false',
    )
    expect(block.querySelector('.page-block-content')?.contains(checkbox)).toBe(false)
    expect(blockEl(container, B).querySelector(MARKER)).toBeNull()
    expect(blockEl(container, B)).not.toHaveAttribute('data-todo-state')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('a click ticks the task, and the checkbox shows what the store then holds', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container, editor } = mount([[A, 0, 'buy milk']], tasks)

    fireEvent.click(await findIn(blockEl(container, A), MARKER))

    expect(tasks.setTask).toHaveBeenCalledWith(A, 'DONE')
    await settle()
    expect(blockEl(container, A).querySelector(MARKER)?.getAttribute('aria-label')).toBe(
      t('block.taskState.done'),
    )
    expect(blockEl(container, A)).toHaveAttribute('data-todo-state', 'DONE')
    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, 'buy milk']])
  })

  it('a state the store clears takes the checkbox off; one it sets again brings it back', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'DONE' })
    const { container } = mount([[A, 0, 'buy milk']], tasks)
    await findIn(blockEl(container, A), MARKER)

    act(() => tasks.setBlock(A, { todo_state: null }))
    expect(blockEl(container, A).querySelector('.page-block-controls')).toBeNull()
    expect(blockEl(container, A)).not.toHaveAttribute('data-todo-state')

    act(() => tasks.setBlock(A, { todo_state: 'TODO' }))
    expect(blockEl(container, A).querySelectorAll('.page-block-controls')).toHaveLength(1)
    expect((await findIn(blockEl(container, A), MARKER)).getAttribute('aria-label')).toBe(
      t('block.taskState.todo'),
    )
  })

  it('Ctrl+Enter cycles the caret’s block, which shows its checkbox', async () => {
    const tasks = new FakeTasks()
    const { container, editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )

    act(() => caret(editor, 1, 0))

    expect(pressIn(editor, 'Enter', { ctrlKey: true })).toBe(true)
    expect(tasks.blocks.get(B)?.todo_state).toBe('TODO')
    expect(rowsOf(editor.state.doc)).toEqual([
      [A, 0, 'one'],
      [B, 0, 'two'],
    ])
    await findIn(blockEl(container, B), MARKER)
    expect(blockEl(container, A).querySelector(MARKER)).toBeNull()
  })
})

describe('direction (#7040)', () => {
  it('runs a block in its own text’s direction, and its controls left to right', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container } = mount([[A, 0, 'שלום']], tasks)

    const block = blockEl(container, A)
    await findIn(block, MARKER)
    expect(block).toHaveAttribute('dir', 'auto')
    expect(block.querySelector('.page-block-controls')).toHaveAttribute('dir', 'ltr')
  })
})

describe('the metadata row', () => {
  function metadataTasks(): FakeTasks {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { priority: '1', due_date: '2026-10-20', scheduled_date: '2026-10-21' })
    tasks.setProperties(A, [
      { key: 'assignee', value: 'Ana' },
      { key: 'repeat', value: 'weekly' },
    ])
    return tasks
  }

  it("on today's page a chip for today shows in the caret's block alone (#7590)", async () => {
    const tasks = new FakeTasks()
    tasks.restingDay = '2026-11-25'
    tasks.setBlock(A, { due_date: '2026-11-25' })
    tasks.setBlock(B, { due_date: '2026-11-25', scheduled_date: '2026-11-24' })
    const { container, editor } = mount(
      [
        [A, 0, 'pay rent'],
        [B, 0, 'call'],
        [C, 0, 'plain'],
      ],
      tasks,
    )
    // No row at all where today was all it held; B's other date stays.
    expect(blockEl(container, A).querySelector(ROW)).toBeNull()
    expect(await findIn(blockEl(container, B), '.scheduled-chip')).toBeInstanceOf(HTMLElement)
    expect(blockEl(container, B).querySelector('.due-date-chip')).toBeNull()

    act(() => void editor.commands.focus(posIn(editor, 0, 0)))
    expect(await findIn(blockEl(container, A), '.due-date-chip')).toBeInstanceOf(HTMLElement)
    expect(blockEl(container, B).querySelector('.due-date-chip')).toBeNull()

    act(() => void editor.commands.setTextSelection(posIn(editor, 2, 0)))
    expect(blockEl(container, A).querySelector(ROW)).toBeNull()

    // Past midnight the page is yesterday's.
    act(() => {
      tasks.restingDay = null
      tasks.changed()
    })
    expect(await findIn(blockEl(container, A), '.due-date-chip')).toBeInstanceOf(HTMLElement)
  })

  it('draws the badge, the date chips, the repeat rule and the property chips under the text, with no a11y violations', async () => {
    const { container } = mount(
      [
        [A, 0, 'pay rent'],
        [B, 0, 'plain'],
      ],
      metadataTasks(),
    )

    const block = blockEl(container, A)
    const badge = await findIn(block, BADGE)
    expect(badge.getAttribute('aria-label')).toBe(t('block.priorityCycle', { level: 'P1' }))
    expect((await findIn(block, '.due-date-chip')).getAttribute('aria-label')).toContain(
      t('block.dueDate', { date: formatFullDate(new Date('2026-10-20T00:00')) }),
    )
    expect(await findIn(block, '.scheduled-chip')).toBeInstanceOf(HTMLElement)
    expect(
      [...block.querySelectorAll('[data-testid="property-chip"]')].map((chip) => chip.textContent),
    ).toEqual([expect.stringContaining('Ana')])
    expect(block.querySelector('.repeat-indicator')).not.toBeNull()
    const row = block.lastElementChild as HTMLElement
    expect(row).toHaveClass('page-block-metadata')
    expect(row.contentEditable).toBe('false')
    expect(block.querySelector('.page-block-content')?.contains(badge)).toBe(false)
    expect(blockEl(container, B).querySelector(ROW)).toBeNull()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('draws the row for each one of what it shows alone, and none for the app’s own properties', () => {
    const tasks = new FakeTasks()
    const D = blockId(4)
    const E = blockId(5)
    const F = blockId(6)
    const G = blockId(7)
    tasks.setBlock(A, { priority: '2' })
    tasks.setBlock(B, { due_date: '2026-10-20' })
    tasks.setBlock(C, { scheduled_date: '2026-10-21' })
    tasks.setProperties(D, [{ key: 'repeat', value: 'daily' }])
    tasks.setProperties(E, [{ key: 'assignee', value: 'Ana' }])
    tasks.setProperties(F, [{ key: 'listStyle', value: 'bullet' }])
    tasks.attachments.take({ [G]: [attachmentOf(G)] })
    // The attachment's preview reads its bytes.
    mockedInvoke.mockImplementation(readsAttachmentBytes)
    const { container } = mount(
      [A, B, C, D, E, F, G].map((id): Row => [id, 0, id]),
      tasks,
    )

    const drawn = (id: string) => blockEl(container, id).querySelector(ROW)
    for (const id of [A, B, C, D, E, G]) expect(drawn(id)).not.toBeNull()
    expect(drawn(F)).toBeNull()
  })

  it('draws a PDF highlight’s place, though its properties are the app’s own', async () => {
    const tasks = new FakeTasks()
    tasks.setProperties(A, [
      { key: 'pdf_attachment', value: 'PDF' },
      { key: 'pdf_page', value: '3' },
    ])
    mockedInvoke.mockImplementation((cmd: string) =>
      cmd === 'read_attachment_meta'
        ? Promise.resolve({ filename: 'paper.pdf' })
        : strictInvokeFallback(cmd),
    )
    const { container } = mount([[A, 0, 'quoted text']], tasks)

    const chip = await findIn(blockEl(container, A), '.pdf-source-chip')
    await waitFor(() =>
      expect(chip.textContent).toBe(t('pdfViewer.source', { filename: 'paper.pdf', page: 3 })),
    )
  })

  it('the badge cycles the priority, the chips open the date picker, the +N pill the drawer', async () => {
    const tasks = metadataTasks()
    tasks.setProperties(
      A,
      ['a', 'b', 'c', 'd'].map((key) => ({ key, value: key })),
    )
    const { container } = mount([[A, 0, 'pay rent']], tasks)
    const block = blockEl(container, A)

    fireEvent.click(await findIn(block, BADGE))
    await settle()
    expect(block.querySelector(BADGE)?.getAttribute('aria-label')).toBe(
      t('block.priorityCycle', { level: 'P2' }),
    )
    fireEvent.click(await findIn(block, '.due-date-chip'))
    fireEvent.click(await findIn(block, '.scheduled-chip'))
    fireEvent.click(await findIn(block, '[data-testid="property-overflow"]'))

    expect(tasks.cyclePriority.mock.calls[0]?.[0]).toBe(A)
    expect(tasks.openDatePicker.mock.calls).toEqual([
      [A, 'due', block.querySelector('.due-date-chip')],
      [A, 'schedule', block.querySelector('.scheduled-chip')],
    ])
    expect(tasks.openPropertyDrawer).toHaveBeenCalledWith(A)
  })

  it('a ref property’s chip goes to its target', async () => {
    const tasks = new FakeTasks()
    useResolveStore.getState().set(B, 'Launch', false)
    tasks.setProperties(A, [{ key: 'project', value: B, kind: 'ref' }])
    const { container } = mount([[A, 0, 'pay rent']], tasks)
    await findIn(blockEl(container, A), '[data-testid="property-chip"]')

    fireEvent.click(
      within(blockEl(container, A)).getByRole('button', {
        name: t('property.openRefTarget', { title: 'Launch' }),
      }),
    )

    expect(tasks.navigate).toHaveBeenCalledWith(B)
  })

  // The reference count, as block mode draws it, opening the block's references.
  it('draws a referenced block’s count, none on another, and opens its references', async () => {
    const tasks = new FakeTasks()
    tasks.refCounts.set(A, 2)
    const { container } = mount(
      [
        [A, 0, 'quoted'],
        [B, 0, 'plain'],
      ],
      tasks,
    )

    const chip = await findIn(blockEl(container, A), '[data-testid="ref-count-chip"]')
    expect(chip).toHaveTextContent('2')
    expect(blockEl(container, B).querySelector(ROW)).toBeNull()
    fireEvent.click(chip)
    expect(tasks.openReferences).toHaveBeenCalledExactlyOnceWith(A)
  })

  it('draws a block’s attached tags, and follows one added and one taken off', async () => {
    const tasks = new FakeTasks()
    useResolveStore.getState().set(B, 'work', false)
    useResolveStore.getState().set(C, 'home', false)
    const { container } = mount([[A, 0, 'pay rent']], tasks)
    const names = () =>
      [...blockEl(container, A).querySelectorAll('[data-variant="tag"]')].map((c) => c.textContent)
    expect(names()).toEqual([])

    for (const tags of [[B], [B, C], [C], []]) {
      act(() => {
        tasks.tags.set(A, tags)
        tasks.changed()
      })
      await waitFor(() => expect(names()).toEqual(tags.map((id) => (id === B ? 'work' : 'home'))))
    }
    expect(blockEl(container, A).querySelector(ROW)).toBeNull()
  })

  it('a new count read redraws the row', async () => {
    const tasks = new FakeTasks()
    const { container } = mount([[A, 0, 'quoted']], tasks)
    expect(blockEl(container, A).querySelector(ROW)).toBeNull()

    act(() => {
      tasks.refCounts.set(A, 1)
      tasks.changed()
    })

    expect(await findIn(blockEl(container, A), '[data-testid="ref-count-chip"]')).toHaveTextContent(
      '1',
    )
  })

  it('a past due date stops looking overdue once the task is finished', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO', due_date: '2000-01-01' })
    const { container } = mount([[A, 0, 'pay rent']], tasks)
    const block = blockEl(container, A)
    expect(await findIn(block, '.due-date-chip')).toHaveClass('bg-alert-error')

    act(() => tasks.setBlock(A, { todo_state: 'DONE' }))
    await waitFor(() => expect(block.querySelector('.due-date-chip')).toHaveClass('bg-chip'))
  })

  it('a store that clears everything takes the row off', async () => {
    const tasks = metadataTasks()
    const { container } = mount([[A, 0, 'pay rent']], tasks)
    await findIn(blockEl(container, A), BADGE)

    act(() => {
      tasks.setBlock(A, { priority: null, due_date: null, scheduled_date: null })
      tasks.setProperties(A, [])
    })

    expect(blockEl(container, A).querySelector(ROW)).toBeNull()
  })

  it('redraws a control only for a change to what it shows', async () => {
    const tasks = metadataTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container } = mount([[A, 0, 'pay rent']], tasks)
    await findIn(blockEl(container, A), BADGE)
    // The attachment's preview reads its bytes.
    mockedInvoke.mockImplementation(readsAttachmentBytes)
    const update = vi.spyOn(ReactRenderer.prototype, 'updateProps')

    act(() => tasks.changed())
    act(() => tasks.setBlock(A, { content: 'elsewhere' }))
    expect(update).not.toHaveBeenCalled()

    const changes: Array<() => void> = [
      () => tasks.setBlock(A, { priority: '3' }),
      () => tasks.setBlock(A, { due_date: '2026-12-01' }),
      () => tasks.setBlock(A, { scheduled_date: '2026-12-02' }),
      () => tasks.setProperties(A, [{ key: 'assignee', value: 'Bo' }]),
      () => tasks.attachments.take({ [A]: [attachmentOf(A)] }),
      () => tasks.setBlock(A, { todo_state: 'DOING' }),
    ]
    for (const change of changes) {
      update.mockClear()
      act(change)
      expect(update).toHaveBeenCalledTimes(1)
    }
    update.mockRestore()
  })
})

describe('the controls mount as the block nears the viewport', () => {
  beforeEach(() => {
    MockIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  function observer(): MockIntersectionObserver {
    expect(MockIntersectionObserver.instances).toHaveLength(1)
    return MockIntersectionObserver.instances[0] as MockIntersectionObserver
  }

  function report(el: Element, isIntersecting: boolean): void {
    act(() => observer().trigger([{ target: el, isIntersecting }]))
  }

  function offscreenTasks(): FakeTasks {
    const tasks = new FakeTasks()
    tasks.setBlock(B, { todo_state: 'TODO', priority: '1' })
    tasks.setProperties(B, [{ key: 'assignee', value: 'Ana' }])
    return tasks
  }

  it('shows each control’s box, the checkbox’s naming its state, and the controls once near', async () => {
    const { container } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task'],
      ],
      offscreenTasks(),
    )
    const block = blockEl(container, B)
    const box = block.querySelector('.page-block-controls') as HTMLElement

    expect(observer().observed.has(block)).toBe(true)
    expect(observer().rootMargin).toBe('100% 0px')
    expect(box).toHaveAttribute('role', 'img')
    expect(box).toHaveAttribute('aria-label', t('block.taskState.todo'))
    expect(box.childElementCount).toBe(0)
    expect(block.querySelector(ROW)?.childElementCount).toBe(0)
    expect(await axe(container)).toHaveNoViolations()

    report(block, false)
    expect(box.childElementCount).toBe(0)

    report(block, true)
    expect(await findIn(block, MARKER)).toBeInstanceOf(HTMLElement)
    expect(await findIn(block, BADGE)).toBeInstanceOf(HTMLElement)
    expect(box).not.toHaveAttribute('role')
    expect(box).not.toHaveAttribute('aria-label')
    expect(observer().observed.has(block)).toBe(false)
  })

  it('a control the block gains once mounted mounts at once; one gained before waits', async () => {
    const tasks = new FakeTasks()
    const { container } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'second'],
      ],
      tasks,
    )
    report(blockEl(container, A), true)

    act(() => {
      tasks.setBlock(A, { todo_state: 'TODO', priority: '1' })
      tasks.setBlock(B, { todo_state: 'TODO' })
    })

    expect(await findIn(blockEl(container, A), MARKER)).toBeInstanceOf(HTMLElement)
    expect(await findIn(blockEl(container, A), BADGE)).toBeInstanceOf(HTMLElement)
    const mounted = blockEl(container, A).querySelector('.page-block-controls') as HTMLElement
    act(() => tasks.setBlock(A, { todo_state: 'DOING' }))
    expect(mounted).not.toHaveAttribute('role')
    expect(mounted).not.toHaveAttribute('aria-label')
    const waiting = blockEl(container, B).querySelector('.page-block-controls') as HTMLElement
    expect(waiting.childElementCount).toBe(0)
    expect(waiting).toHaveAttribute('aria-label', t('block.taskState.todo'))

    act(() => tasks.setBlock(B, { todo_state: 'DONE' }))
    expect(waiting).toHaveAttribute('aria-label', t('block.taskState.done'))
  })

  it('watches the blocks from the scroller the page is in, one observer for every block', async () => {
    const { container, editor, getByTestId } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task'],
      ],
      offscreenTasks(),
    )
    expect(observer().root).toBe(getByTestId('scroller'))

    // As a reload brings a new block in, the caret staying in the first block.
    act(() => {
      const third = editor.schema.nodeFromJSON({
        type: 'pageBlock',
        attrs: { blockId: C, depth: 0 },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'third' }] }],
      })
      editor.view.dispatch(
        editor.state.tr.insert(editor.state.doc.content.size, third).setMeta(REMOTE_PATCH, true),
      )
    })

    expect(observer().observed.has(blockEl(container, C))).toBe(true)
    expect(observer().observed.has(blockEl(container, B))).toBe(true)
  })

  it('a block drawn anew mounts its controls at once if its id mounted them before, else waits', async () => {
    const tasks = offscreenTasks()
    tasks.setBlock(C, { todo_state: 'DONE' })
    const { container, editor } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task'],
        [C, 0, 'later'],
      ],
      tasks,
    )
    report(blockEl(container, B), true)
    await findIn(blockEl(container, B), MARKER)

    // As a reload brings a new depth in, the caret staying in the first block.
    act(() => {
      const { doc } = editor.state
      const second = doc.child(0).nodeSize
      const third = second + doc.child(1).nodeSize
      editor.view.dispatch(
        editor.state.tr
          .setNodeAttribute(second, 'depth', 1)
          .setNodeAttribute(third, 'depth', 1)
          .setMeta(REMOTE_PATCH, true),
      )
    })

    expect(blockEl(container, B)).toHaveAttribute('data-depth', '1')
    expect(await findIn(blockEl(container, B), MARKER)).toBeInstanceOf(HTMLElement)
    const later = blockEl(container, C)
    expect(later).toHaveAttribute('data-depth', '1')
    expect(later.querySelector(MARKER)).toBeNull()
    expect(observer().observed.has(later)).toBe(true)
  })

  it('a block whose child the caret selects mounts its controls', async () => {
    const { container, editor } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task\n\n---'],
      ],
      offscreenTasks(),
    )

    act(() => {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, ruleIn(editor, 1))),
      )
    })

    expect(await findIn(blockEl(container, B), MARKER)).toBeInstanceOf(HTMLElement)
  })

  it('a block selected whole mounts no other block’s controls', async () => {
    const { container, editor } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task'],
      ],
      offscreenTasks(),
    )

    // The selection's head is past the block, where the next one starts.
    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)))
    })
    await settle()

    expect(blockEl(container, B).querySelector(MARKER)).toBeNull()
  })

  it('the caret entering a block mounts its controls', async () => {
    const { container, editor } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task'],
      ],
      offscreenTasks(),
    )

    act(() => caret(editor, 1, 2))

    expect(await findIn(blockEl(container, B), MARKER)).toBeInstanceOf(HTMLElement)
  })

  it('a mounted block drawn anew, at a new depth, mounts its controls at once', async () => {
    const tasks = offscreenTasks()
    const { container, editor } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task'],
      ],
      tasks,
    )
    report(blockEl(container, B), true)
    await findIn(blockEl(container, B), MARKER)

    act(() => caret(editor, 1, 0))
    expect(pressIn(editor, 'Tab')).toBe(true)

    expect(rowsOf(editor.state.doc)).toEqual([
      [A, 0, 'first'],
      [B, 1, 'task'],
    ])
    const drawn = blockEl(container, B)
    expect(drawn).toHaveAttribute('data-depth', '1')
    expect(await findIn(drawn, MARKER)).toBeInstanceOf(HTMLElement)
    expect(observer().observed.has(drawn)).toBe(false)
  })

  it('a block deleted before it nears the view is no longer observed, nor listens', () => {
    const tasks = offscreenTasks()
    const { container, editor } = mount(
      [
        [A, 0, 'first'],
        [B, 0, 'task'],
      ],
      tasks,
    )
    const block = blockEl(container, B)
    expect(tasks.listenerCount()).toBe(2)

    act(() => {
      editor.commands.deleteRange({
        from: editor.state.doc.child(0).nodeSize,
        to: editor.state.doc.content.size,
      })
    })

    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, 'first']])
    expect(observer().observed.has(block)).toBe(false)
    expect(tasks.listenerCount()).toBe(1)
  })
})

describe('the view follows its block', () => {
  it('a block whose id changes draws that id’s controls', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    tasks.setBlock(B, { priority: '2' })
    const { container, editor } = mount([[A, 0, 'one']], tasks)
    await findIn(blockEl(container, A), MARKER)

    act(() => {
      // As a reload brings it in: the id rules leave the backend's ids be.
      editor.view.dispatch(
        editor.state.tr.setNodeAttribute(0, 'blockId', B).setMeta(REMOTE_PATCH, true),
      )
    })

    const block = blockEl(container, B)
    expect(block.querySelector(MARKER)).toBeNull()
    expect(await findIn(block, BADGE)).toBeInstanceOf(HTMLElement)
  })

  it('typing in a block keeps its view and its controls', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container, editor } = mount([[A, 0, 'one']], tasks)
    const block = blockEl(container, A)
    const checkbox = await findIn(block, MARKER)

    act(() => {
      editor
        .chain()
        .setTextSelection(posIn(editor, 0, 3))
        .insertContent('!')
        .run()
    })

    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, 'one!']])
    expect(blockEl(container, A)).toBe(block)
    expect(block.querySelector(MARKER)).toBe(checkbox)
  })

  it('a selection made in a control’s text is read as the editor’s', async () => {
    const tasks = new FakeTasks()
    tasks.setProperties(B, [{ key: 'assignee', value: 'Ana' }])
    const { container, editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )
    const chip = await findIn(blockEl(container, B), '[data-testid="property-chip"]')
    act(() => {
      editor.view.focus()
      caret(editor, 0, 1)
    })
    const text = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT).nextNode() as Text

    act(() => {
      document.getSelection()?.collapse(text, 1)
      ;(editor.view as unknown as { domObserver: { flush: () => void } }).domObserver.flush()
    })

    expect(editor.state.selection.$head.index(0)).toBe(1)
  })

  it('a key in a control is the control’s, and one in the text the editor’s', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO', priority: '1' })
    const { container, editor } = mount([[A, 0, 'one']], tasks)
    const block = blockEl(container, A)

    fireEvent.keyDown(await findIn(block, MARKER), { key: 'Enter', ctrlKey: true })
    fireEvent.keyDown(await findIn(block, BADGE), { key: 'Enter', ctrlKey: true })
    expect(tasks.cycle).not.toHaveBeenCalled()

    act(() => editor.view.focus())
    fireEvent.keyDown(block.querySelector('.page-block-content p') as HTMLElement, {
      key: 'Enter',
      ctrlKey: true,
    })
    expect(tasks.cycle).toHaveBeenCalledTimes(1)
  })

  it('a paste on a focused control leaves the text be; one in the text pastes at the caret', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container, editor } = mount([[A, 0, 'one']], tasks)
    const block = blockEl(container, A)
    act(() => caret(editor, 0, 3))
    const paste = (target: Element) =>
      act(() => {
        fireEvent.paste(target, {
          clipboardData: {
            files: [],
            types: ['text/plain'],
            getData: (type: string) => (type === 'text/plain' ? '!' : ''),
          },
        })
      })

    const checkbox = await findIn(block, MARKER)
    act(() => checkbox.focus())
    paste(checkbox)
    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, 'one']])

    paste(block.querySelector('.page-block-content p') as HTMLElement)
    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, 'one!']])
  })

  it('a block is its chevron’s hover and focus group, as block mode’s row is', () => {
    const { container } = mount([
      [A, 0, 'parent'],
      [B, 1, 'child'],
    ])
    const block = blockEl(container, A)
    const chevron = block.querySelector('[data-testid="collapse-toggle"]') as HTMLElement

    // At rest the chevron shows only on hovering or focusing within its `group`.
    expect(chevron).toHaveClass('group-hover:opacity-100', 'group-focus-within:opacity-100')
    expect(chevron.closest('.group')).toBe(block)
  })

  it('its chevron folds the block and shows it folded, then unfolds it', () => {
    const { container } = mount([
      [A, 0, 'a'],
      [B, 1, 'b'],
    ])
    const chevron = blockEl(container, A).querySelector(
      '[data-testid="collapse-toggle"]',
    ) as HTMLElement

    for (const folded of [true, false]) {
      act(() => {
        fireEvent.click(chevron)
      })
      expect(blockEl(container, B).classList.contains('page-block-hidden')).toBe(folded)
      expect(chevron).toHaveAttribute('aria-expanded', String(!folded))
    }
  })

  it('draws an attached picture under the text only until the text holds it', async () => {
    mockedInvoke.mockImplementation(readsAttachmentBytes)
    const picture = { ...attachmentOf(A), mime_type: 'image/png', filename: 'photo.png' }
    const tasks = new FakeTasks()
    tasks.attachments.take({ [A]: [picture] })
    const { container, editor } = mount([[A, 0, 'x']], tasks)
    await findIn(blockEl(container, A), '[data-testid="attachment-section"]')

    act(() => {
      editor.commands.insertContentAt(2, {
        type: 'image',
        attrs: { src: `attachment:${picture.id}` },
      })
    })
    await settle()

    expect(blockEl(container, A).querySelector('[data-testid="attachment-section"]')).toBeNull()
  })
})

describe('the outline lines', () => {
  it('draws one per level above a block, and as many as its depth once it is indented', () => {
    const { container, editor } = mount([
      [A, 0, 'one'],
      [B, 1, 'two'],
      [C, 1, 'three'],
    ])
    const cells = () =>
      [A, B, C].map((id) =>
        [...blockEl(container, id).querySelectorAll('.indent-guide')].map((el) =>
          el.getAttribute('data-cell'),
        ),
      )
    expect(cells()).toEqual([[], ['1'], ['1']])
    expect(blockEl(container, C).style.marginLeft).toBe('calc(var(--indent-width) * 1)')

    act(() => caret(editor, 2, 0))
    expect(pressIn(editor, 'Tab')).toBe(true)
    expect(cells()).toEqual([[], ['1'], ['2', '1']])
  })

  it('run straight down from the blocks above, and are not read out', () => {
    const { container } = mount([
      [A, 0, 'one'],
      [B, 1, 'two'],
      [C, 2, 'three'],
    ])
    const indents = (length: string) => Number(/--indent-width\) \* (-?\d+)/.exec(length)?.[1])
    const lines = (id: string) => {
      const block = blockEl(container, id)
      return [...block.querySelectorAll<HTMLElement>('.indent-guide')].map((line) => ({
        fromPageEdge: indents(block.style.marginLeft) + indents(line.style.left),
        hidden: line.getAttribute('aria-hidden'),
      }))
    }

    const underA = { fromPageEdge: 0, hidden: 'true' }
    const underB = { fromPageEdge: 1, hidden: 'true' }
    expect(lines(B)).toEqual([underA])
    expect(lines(C)).toEqual([underA, underB])
  })
})

describe('the list marker', () => {
  function mountList(rows: readonly Row[], styles: Record<string, PropertyRow[]>) {
    const lists = new PageLists(
      styles,
      rows.map(([id, depth]) => ({ id, depth })),
      () => false,
    )
    const mounted = mountNodeViews(rows, undefined, lists)
    teardown = () => {
      mounted.unmount()
      mounted.editor.destroy()
    }
    return mounted
  }

  const markerIn = (container: HTMLElement, id: string) =>
    blockEl(container, id).querySelector(':scope > [data-testid="list-marker"]')

  it('leads a list block’s first line, outside the text and hidden from assistive technology', () => {
    const { container } = mountList(
      [
        [A, 0, 'dot'],
        [B, 0, 'plain'],
      ],
      { [A]: listStyle('bullet') },
    )

    const marker = markerIn(container, A) as HTMLElement
    expect(marker.textContent).toBe('•')
    expect(marker).toHaveAttribute('data-list-style', 'bullet')
    expect(marker).toHaveClass('list-marker')
    expect(marker).toHaveAttribute('aria-hidden', 'true')
    expect(marker.contentEditable).toBe('false')
    expect(marker.nextElementSibling).toHaveClass('page-block-content')
    expect(markerIn(container, B)).toBeNull()
  })

  it('follows a style given, changed or taken off, in place', () => {
    const { container, lists } = mountList(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      { [A]: listStyle('bullet') },
    )
    const marker = markerIn(container, A)

    act(() => {
      lists.want(A, 'ordered')
      lists.want(B, 'ordered')
    })
    expect([markerIn(container, A)?.textContent, markerIn(container, B)?.textContent]).toEqual([
      '1.',
      '2.',
    ])
    expect(markerIn(container, A)).toBe(marker)
    expect(marker).toHaveAttribute('data-list-style', 'ordered')

    act(() => {
      lists.want(A, 'none')
    })
    expect(markerIn(container, A)).toBeNull()
    expect(markerIn(container, B)?.textContent).toBe('1.')
  })

  it('a block whose text stops opening with a paragraph loses its marker in place, and has it back once it opens with one', () => {
    const { container, editor } = mountList(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      { [A]: listStyle('bullet'), [B]: listStyle('bullet') },
    )
    const block = blockEl(container, A)
    // As a change brought in from elsewhere, which leaves the style as it is.
    const retype = (type: string, attrs?: Record<string, unknown>) =>
      act(() => {
        editor.view.dispatch(
          editor.state.tr
            .setNodeMarkup(posIn(editor, 0, 0) - 1, editor.schema.nodes[type], attrs)
            .setMeta(REMOTE_PATCH, true),
        )
      })

    retype('heading', { level: 1 })
    expect(blockEl(container, A)).toBe(block)
    expect(markerIn(container, A)).toBeNull()
    expect(blockEl(container, A)).not.toHaveAttribute('data-list-item')
    expect(markerIn(container, B)?.textContent).toBe('•')

    retype('paragraph')
    expect(blockEl(container, A)).toBe(block)
    expect(markerIn(container, A)?.textContent).toBe('•')
    expect(blockEl(container, A)).toHaveAttribute('data-list-item')
  })

  it('marks a list block, and only one, as a list item, which the CSS sets closer than a paragraph', () => {
    const { container, lists } = mountList(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      { [A]: listStyle('bullet') },
    )
    expect(blockEl(container, A)).toHaveAttribute('data-list-item')
    expect(blockEl(container, B)).not.toHaveAttribute('data-list-item')

    act(() => {
      lists.want(A, 'none')
      lists.want(B, 'ordered')
    })
    expect(blockEl(container, A)).not.toHaveAttribute('data-list-item')
    expect(blockEl(container, B)).toHaveAttribute('data-list-item')
  })

  it('marks a task as a list item for as long as it is one', () => {
    const tasks = new FakeTasks()
    const { container } = mount([[A, 0, 'one']], tasks)
    expect(blockEl(container, A)).not.toHaveAttribute('data-list-item')
    act(() => tasks.setBlock(A, { todo_state: 'TODO' }))
    expect(blockEl(container, A)).toHaveAttribute('data-list-item')
    act(() => tasks.setBlock(A, { todo_state: null }))
    expect(blockEl(container, A)).not.toHaveAttribute('data-list-item')
  })

  it('a block’s view deleted stops listening to its marker', () => {
    const lists = new PageLists(
      { [B]: listStyle('bullet') },
      [
        { id: A, depth: 0 },
        { id: B, depth: 0 },
      ],
      () => false,
    )
    const stopped: string[] = []
    const subscribe = lists.subscribe.bind(lists)
    vi.spyOn(lists, 'subscribe').mockImplementation((id, listener) => {
      const off = subscribe(id, listener)
      return () => {
        stopped.push(id)
        off()
      }
    })
    const { editor, unmount } = mountNodeViews(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      undefined,
      lists,
    )
    teardown = () => {
      unmount()
      editor.destroy()
    }
    // The views drawn before the editor was in the page are gone.
    stopped.length = 0

    act(() => {
      editor.commands.deleteRange({
        from: editor.state.doc.child(0).nodeSize,
        to: editor.state.doc.content.size,
      })
    })

    expect(stopped).toEqual([B])
  })
})

describe('a query or an embed', () => {
  const QUERY = '{{query tag:work}}'
  const rendered = (container: HTMLElement, id: string) =>
    blockEl(container, id).querySelector(':scope > .page-block-rendered')

  beforeEach(() => {
    seedBlocks()
    useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  /** Replace block `index`'s text with `text`, as a reload brings it in. */
  function reload(editor: Editor, index: number, text: string): void {
    act(() => {
      const from = posIn(editor, index, 0)
      const to = from + editor.state.doc.child(index).child(0).content.size
      editor.view.dispatch(editor.state.tr.insertText(text, from, to).setMeta(REMOTE_PATCH, true))
    })
  }

  it('draws its results after the text, a plain block none', async () => {
    const { container } = mount([
      [A, 0, 'first'],
      [B, 0, QUERY],
    ])
    await settle()

    const drawn = rendered(container, B) as HTMLElement
    expect(drawn.previousElementSibling).toHaveClass('page-block-content')
    expect(drawn.contentEditable).toBe('false')
    expect(blockEl(container, B)).toHaveAttribute(RENDERED, '')
    expect(drawn).toHaveTextContent('tag: work')
    expect(rendered(container, A)).toBeNull()
    expect(blockEl(container, A)).not.toHaveAttribute(RENDERED)
  })

  it('a reload that makes a block a query draws its results; one that makes it plain takes them off', async () => {
    const { container, editor } = mount([
      [A, 0, 'first'],
      [B, 0, QUERY],
    ])

    reload(editor, 0, '{{query tag:personal}}')
    reload(editor, 1, 'plain now')
    reload(editor, 0, QUERY)
    await settle()

    expect(rendered(container, A)).toHaveTextContent('tag: work')
    expect(blockEl(container, A).querySelectorAll('.page-block-rendered')).toHaveLength(1)
    expect(blockEl(container, A)).toHaveAttribute(RENDERED, '')
    expect(rendered(container, B)).toBeNull()
    expect(blockEl(container, B)).not.toHaveAttribute(RENDERED)
  })

  it('its results mount once the block nears the view, as the other controls do', async () => {
    MockIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    const { container } = mount([
      [A, 0, 'first'],
      [B, 0, QUERY],
    ])
    await settle()
    const box = rendered(container, B) as HTMLElement
    expect(box.childElementCount).toBe(0)

    act(() => {
      ;(MockIntersectionObserver.instances[0] as MockIntersectionObserver).trigger([
        { target: blockEl(container, B), isIntersecting: true },
      ])
    })
    await settle()

    expect(box).toHaveTextContent('tag: work')
  })

  it('while the caret is in the block its results keep the text it came with', async () => {
    const { container, editor } = mount([
      [A, 0, 'first'],
      [B, 0, QUERY],
    ])
    act(() => {
      editor.view.focus()
      caret(editor, 1, 0)
    })

    reload(editor, 1, '{{query tag:personal}}')
    await settle()
    expect(rendered(container, B)).toHaveTextContent('tag: work')

    act(() => caret(editor, 0, 0))
    await settle()
    expect(rendered(container, B)).toHaveTextContent('tag: personal')
  })
})

describe('the task keys', () => {
  it('Ctrl+Shift+1–3 set the caret’s block’s priority, and its badge shows it', async () => {
    const tasks = new FakeTasks()
    const { container, editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )
    act(() => caret(editor, 1, 1))

    for (const level of ['1', '2', '3'] as const) {
      expect(pressIn(editor, level, { ctrlKey: true, shiftKey: true })).toBe(true)
      expect(tasks.blocks.get(B)?.priority).toBe(level)
    }
    expect(tasks.setPriorities).not.toHaveBeenCalled()
    expect((await findIn(blockEl(container, B), BADGE)).getAttribute('aria-label')).toBe(
      t('block.priorityCycle', { level: 'P3' }),
    )
    expect(tasks.blocks.get(A)).toBeUndefined()
  })

  it('Ctrl+Shift+J copies each block selected once, those under it with it, and none after Ctrl+A', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 1, 'under'],
        [C, 0, 'two'],
      ],
      tasks,
    )
    const chord = () => pressIn(editor, 'j', { ctrlKey: true, shiftKey: true })
    act(() => caret(editor, 1, 0))
    expect(chord()).toBe(true)
    act(() => {
      editor.commands.setTextSelection({ from: posIn(editor, 0, 1), to: posIn(editor, 2, 1) })
    })
    expect(chord()).toBe(true)
    act(() => {
      editor.commands.selectAll()
    })
    chord()

    expect(tasks.duplicate.mock.calls).toEqual([[[B]], [[A, C]]])
  })

  it('Ctrl+Shift+D opens the date picker to link a date, Ctrl+Shift+P and Ctrl+Shift+Y the caret’s block’s drawer and history', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )
    act(() => caret(editor, 1, 0))

    expect(pressIn(editor, 'D', { ctrlKey: true, shiftKey: true })).toBe(true)
    expect(pressIn(editor, 'P', { ctrlKey: true, shiftKey: true })).toBe(true)
    expect(pressIn(editor, 'Y', { ctrlKey: true, shiftKey: true })).toBe(true)
    expect(pressIn(editor, 'x')).toBe(false)

    expect(tasks.openDateLinkPicker).toHaveBeenCalledTimes(1)
    expect(tasks.openPropertyDrawer.mock.calls).toEqual([[B]])
    expect(tasks.openHistory.mock.calls).toEqual([[B]])
    expect(tasks.cycle).not.toHaveBeenCalled()
  })

  it('a key set for the due date opens its picker for the caret’s block, or for every selected one', () => {
    setCustomShortcut('setDueDate', 'Ctrl + Alt + U')
    onTestFinished(() => resetShortcut('setDueDate'))
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )
    act(() => caret(editor, 1, 0))

    expect(pressIn(editor, 'u', { ctrlKey: true, altKey: true })).toBe(true)
    expect(tasks.openDatePicker.mock.calls).toEqual([[B, 'due']])

    act(() => {
      editor.commands.setTextSelection({ from: posIn(editor, 0, 1), to: posIn(editor, 1, 1) })
    })
    expect(pressIn(editor, 'u', { ctrlKey: true, altKey: true })).toBe(true)
    expect(tasks.openDatesPicker.mock.calls).toEqual([[[A, B], 'due']])
    expect(tasks.openDatePicker).toHaveBeenCalledTimes(1)
  })

  it('over several blocks act on each: a priority, TODO, and none once all are tasks', () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'DONE' })
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
        [C, 0, 'three'],
      ],
      tasks,
    )
    act(() => {
      editor.commands.setTextSelection({ from: posIn(editor, 0, 1), to: posIn(editor, 1, 1) })
    })
    const states = () => [A, B, C].map((id) => tasks.blocks.get(id)?.todo_state ?? null)

    expect(pressIn(editor, 'Enter', { ctrlKey: true })).toBe(true)
    expect(states()).toEqual(['TODO', 'TODO', null])
    expect(pressIn(editor, 'Enter', { ctrlKey: true })).toBe(true)
    expect(states()).toEqual([null, null, null])
    expect(pressIn(editor, '2', { ctrlKey: true, shiftKey: true })).toBe(true)
    expect([A, B, C].map((id) => tasks.blocks.get(id)?.priority ?? null)).toEqual(['2', '2', null])
  })

  it('act on the block whose child the caret selects', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two\n\n---'],
      ],
      tasks,
    )
    act(() => {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, ruleIn(editor, 1))),
      )
    })

    expect(pressIn(editor, 'Enter', { ctrlKey: true })).toBe(true)
    expect(pressIn(editor, '2', { ctrlKey: true, shiftKey: true })).toBe(true)

    expect(tasks.blocks.get(B)).toMatchObject({ todo_state: 'TODO', priority: '2' })
  })

  it('over a collapsed block leave the ones it hides alone, wherever the selection ends', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 1, 'hidden'],
        [C, 0, 'three'],
      ],
      tasks,
    )
    act(() => {
      toggleFold(A)(editor.state, editor.view.dispatch)
      editor.commands.setTextSelection({ from: posIn(editor, 0, 0), to: posIn(editor, 2, 5) })
    })
    for (const id of [A, C]) tasks.setBlock(id, { todo_state: 'TODO' })
    const states = () => [A, B, C].map((id) => tasks.blocks.get(id)?.todo_state ?? null)

    expect(pressIn(editor, 'Enter', { ctrlKey: true })).toBe(true)
    expect(states()).toEqual([null, null, null])
    expect(pressIn(editor, '1', { ctrlKey: true, shiftKey: true })).toBe(true)
    expect([A, B, C].map((id) => tasks.blocks.get(id)?.priority ?? null)).toEqual(['1', null, '1'])
  })

  it('with the whole page selected, no key acts on a block, and the text stays', () => {
    const tasks = new FakeTasks()
    const { editor } = mount([[A, 0, 'one']], tasks)
    const selectAll = () =>
      act(() => {
        editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
      })

    selectAll()
    expect(pressIn(editor, 'P', { ctrlKey: true, shiftKey: true })).toBe(false)
    expect(pressIn(editor, '1', { ctrlKey: true, shiftKey: true })).toBe(false)
    pressIn(editor, 'J', { ctrlKey: true, shiftKey: true })
    // Not the hard break of the editor's own Ctrl+Enter, in place of the page's text.
    expect(pressIn(editor, 'Enter', { ctrlKey: true })).toBe(true)
    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, 'one']])
    expect(tasks.setTodo).not.toHaveBeenCalled()
    expect(tasks.cycle).not.toHaveBeenCalled()
    expect(tasks.openPropertyDrawer).not.toHaveBeenCalled()
    expect(tasks.setPriority).not.toHaveBeenCalled()
  })
})

describe('Backspace and Delete at a task', () => {
  /** Plain block A, then `state` task B with a date, then plain block C. */
  function taskBetween(state = 'TODO') {
    const tasks = new FakeTasks()
    tasks.setBlock(B, { todo_state: state, due_date: '2026-12-31', priority: '1' })
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
        [C, 0, 'three'],
      ],
      tasks,
    )
    return { tasks, editor, texts: () => rowsOf(editor.state.doc).map(([, , text]) => text) }
  }

  it.each([
    ['Backspace', {}, 1, 0],
    ['Backspace', { ctrlKey: true }, 1, 0],
    ['Delete', {}, 0, 3],
    ['Delete', { ctrlKey: true }, 0, 3],
  ])('%s %o takes the checkbox alone off, then joins the lines', (key, held, block, offset) => {
    const { tasks, editor, texts } = taskBetween('DONE')
    act(() => caret(editor, block, offset))

    expect(pressIn(editor, key, held)).toBe(true)
    expect(texts()).toEqual(['one', 'two', 'three'])
    expect(tasks.blocks.get(B)).toMatchObject({
      todo_state: null,
      due_date: '2026-12-31',
      priority: '1',
    })

    expect(pressIn(editor, key, held)).toBe(true)
    expect(texts()).toEqual(['onetwo', 'three'])
    expect(tasks.setTask).toHaveBeenCalledOnce()
  })

  it.each([
    ['Backspace', ['---', 'two'], 1, 0],
    ['Delete', ['one', '---'], 0, 3],
  ] as const)(
    '%s that goes to a divider leaves the task one',
    (key, [above, below], block, offset) => {
      const tasks = new FakeTasks()
      tasks.setBlock(B, { todo_state: 'TODO' })
      const { editor } = mount(
        [
          [A, 0, above],
          [B, 0, below],
        ],
        tasks,
      )
      act(() => caret(editor, block, offset))

      expect(pressIn(editor, key)).toBe(true)
      expect(editor.state.selection).toHaveProperty('node.type.name', 'horizontalRule')
      expect(tasks.setTask).not.toHaveBeenCalled()
    },
  )

  it.each(['- two', '> two', '# two'])(
    'Backspace at the start of the task %j takes the checkbox alone off',
    (text) => {
      const tasks = new FakeTasks()
      tasks.setBlock(B, { todo_state: 'TODO' })
      const rows: Row[] = [
        [A, 0, 'one'],
        [B, 0, text],
      ]
      const { editor } = mount(rows, tasks)
      const start = Selection.near(editor.state.doc.resolve(startOf(editor.state.doc, 1)))
      act(() => editor.view.dispatch(editor.state.tr.setSelection(start)))

      expect(pressIn(editor, 'Backspace')).toBe(true)
      expect(tasks.setTask).toHaveBeenCalledExactlyOnceWith(B, null)
      expect(rowsOf(editor.state.doc)).toEqual(rows)
    },
  )

  it('Backspace at the start of a table leaves its task one', () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { editor } = mount([[A, 0, '| h |\n| --- |\n| x |']], tasks)
    act(() => {
      editor.commands.setTextSelection(Selection.atStart(editor.state.doc).from)
    })

    pressIn(editor, 'Backspace')

    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('inside the text, or with text selected, both are the editor’s', () => {
    const { tasks, editor, texts } = taskBetween()
    act(() => caret(editor, 1, 1))
    expect(pressIn(editor, 'Backspace')).toBe(false)
    act(() => caret(editor, 0, 1))
    expect(pressIn(editor, 'Delete')).toBe(false)
    act(() => {
      editor.commands.setTextSelection({ from: posIn(editor, 1, 0), to: posIn(editor, 1, 2) })
    })
    pressIn(editor, 'Backspace')
    expect(texts()).toEqual(['one', 'o', 'three'])
    act(() =>
      editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc))),
    )
    pressIn(editor, 'Backspace')

    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('Backspace at the start of a task’s second paragraph joins its paragraphs', () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { editor } = mount([[A, 0, 'one\n\ntwo']], tasks)
    act(() => caret(editor, 0, 'one'.length + 2))

    pressIn(editor, 'Backspace')

    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, 'onetwo']])
    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('Delete on an empty line keeps the task under it', () => {
    const tasks = new FakeTasks()
    tasks.setBlock(B, { todo_state: 'TODO' })
    const { editor } = mount(
      [
        [A, 0, ''],
        [B, 0, 'two'],
      ],
      tasks,
    )
    act(() => caret(editor, 0, 0))

    pressIn(editor, 'Delete')

    expect(rowsOf(editor.state.doc)).toEqual([[B, 0, 'two']])
    expect(tasks.setTask).not.toHaveBeenCalled()
  })
})

describe('a task marker typed at a block’s start', () => {
  /** Block A as `markdown`, then block B, the caret at A's `offset`; `lists` gives A a style. */
  function open(markdown: string, offset = 0) {
    const tasks = new FakeTasks()
    const { editor, lists } = mount(
      [
        [A, 0, markdown],
        [B, 0, 'after'],
      ],
      tasks,
    )
    act(() => caret(editor, 0, offset))
    return {
      tasks,
      editor,
      lists,
      type: (text: string) => act(() => typeText(editor, text)),
      text: () => rowsOf(editor.state.doc)[0]?.[2],
    }
  }

  it.each([
    ['[ ] ', 'TODO'],
    ['[] ', 'TODO'],
    ['[x] ', 'DONE'],
    ['[/] ', 'DOING'],
  ])('`%s` makes the block that task, without the marker', (marker, state) => {
    const { tasks, type, text } = open('buy milk')

    type(marker)

    expect(text()).toBe('buy milk')
    expect(tasks.setTask.mock.calls).toEqual([[A, state]])
  })

  it('that comes in one piece with other text leaves that text', () => {
    const { tasks, editor, text } = open('milk')
    const { from } = editor.state.selection
    act(() => {
      editor.view.someProp('handleTextInput', (f) =>
        f(editor.view, from, from, '[ ] buy ', () => editor.state.tr),
      )
    })

    expect(text()).toBe('buy milk')
    expect(tasks.setTask.mock.calls).toEqual([[A, 'TODO']])
  })

  it.each([
    ['in a list in the block', '- one', 1],
    ['in a quote', '> one', 1],
    ['in a heading', '# one', 0],
  ])('%s stays text', (_, markdown, inside) => {
    const { tasks, editor, type } = open(markdown)
    act(() => {
      editor.commands.setTextSelection(posIn(editor, 0, inside))
    })

    type('[ ] ')

    expect(editor.state.doc.child(0).textContent).toBe('[ ] one')
    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('in the block’s second paragraph stays text', () => {
    const { tasks, editor, type } = open('one\n\ntwo')
    act(() => {
      editor.commands.setTextSelection(posIn(editor, 0, 'one'.length + 2))
    })

    type('[ ] ')

    expect(editor.state.doc.child(0).textContent).toBe('one[ ] two')
    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('that the block held as text stays text as more is typed after it', () => {
    const { tasks, type, text } = open('\\[ \\] milk', '[ ] '.length)

    type('buy ')

    expect(text()).toBe('\\[ \\] buy milk')
    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('undone is text again, the block what it was; redone the task, a peer’s change in between', () => {
    const { tasks, editor, lists, type, text } = open('milk')
    act(() => void lists.want(A, 'bullet'))
    type('[x] ')
    tasks.setKind.mockClear()

    act(() => void editor.commands.undo())
    expect(text()).toBe('\\[x\\] milk')
    expect(tasks.setKind.mock.calls).toEqual([[A, { task: null, style: 'bullet' }]])

    tasks.setKind.mockClear()
    act(() => {
      const { tr } = editor.state
      editor.view.dispatch(
        tr
          .insertText('!', posIn(editor, 1, 'after'.length))
          .setMeta(REMOTE_PATCH, true)
          .setMeta('addToHistory', false),
      )
    })
    expect(tasks.setKind).not.toHaveBeenCalled()
    act(() => void editor.commands.redo())

    expect(text()).toBe('milk')
    expect(tasks.setKind.mock.calls).toEqual([[A, { task: 'DONE', style: 'none' }]])
  })

  it('of a block deleted since is given nothing by the undo that brings the block back', () => {
    const { tasks, editor, type } = open('milk')
    type('[x] ')
    tasks.setKind.mockClear()

    act(() => {
      const { tr } = editor.state
      editor.view.dispatch(closeHistory(tr).delete(0, tr.doc.child(0).nodeSize))
    })
    expect(rowsOf(editor.state.doc)).toEqual([[B, 0, 'after']])
    act(() => void editor.commands.undo())

    expect(rowsOf(editor.state.doc)).toEqual([
      [A, 0, 'milk'],
      [B, 0, 'after'],
    ])
    expect(tasks.setKind).not.toHaveBeenCalled()
  })

  it('makes the block a task for its keys until the write settles, and then its row says', async () => {
    const { tasks, editor, type, text } = open('milk')
    let settleWrite = (): void => {}
    // A write refused: the row never holds the task.
    tasks.setBlock(A, { todo_state: null })
    tasks.setTask.mockImplementation(() => new Promise<void>((done) => (settleWrite = done)))
    type('[ ] ')
    tasks.setTask.mockClear()

    expect(pressIn(editor, 'Backspace')).toBe(true)
    expect(tasks.setTask.mock.calls).toEqual([[A, null]])

    type('[ ] ')
    tasks.setTask.mockClear()
    await act(async () => settleWrite())
    pressIn(editor, 'Backspace')
    expect(tasks.setTask).not.toHaveBeenCalled()
    expect(text()).toBe('milk')
  })

  describe('in a block no save makes', () => {
    const editorListeners = (editor: Editor) =>
      (editor as unknown as { callbacks: { transaction: unknown[] } }).callbacks.transaction

    /** The marker typed before `milk`, and its task's save, to refuse. */
    function refusable(marker = '[ ] ') {
      const opened = open('milk')
      const { tasks, editor, type } = opened
      let settleWrite = (): void => {}
      tasks.setTask.mockImplementation(() => new Promise<void>((done) => (settleWrite = done)))
      type(marker)
      const block = () => editor.state.doc.child(0).textContent
      return { ...opened, block, refuse: () => act(async () => settleWrite()) }
    }

    it.each(['[ ] ', '[/] ', '[x] ', '[-] '])(
      '%j is text again, the caret after it',
      async (marker) => {
        const { editor, block, refuse } = refusable(marker)
        const waiting = editorListeners(editor).length
        expect(block()).toBe('milk')
        await refuse()
        expect(editorListeners(editor)).toHaveLength(waiting - 1)
        expect(block()).toBe(`${marker}milk`)
        expect(editor.state.selection.$head.parentOffset).toBe(marker.length)
      },
    )

    it('stays as it was typed where an undo took the task back, which leaves the text', async () => {
      const { tasks, editor, block, refuse } = refusable()
      // The store has no row to show it on.
      tasks.setKind.mockImplementation(() => {})
      act(() => void editor.commands.undo())
      expect(block()).toBe('[ ] milk')
      await refuse()
      expect(block()).toBe('[ ] milk')
    })

    it.each([
      ['a task for Enter', false],
      ['text again when the save is refused', true],
    ])('undone and redone before that save is answered, is %s', async (_, refused) => {
      const { tasks, editor, block, refuse } = refusable()
      act(() => void editor.commands.undo())
      act(() => void editor.commands.redo())
      expect(block()).toBe('milk')

      if (refused) {
        await refuse()
        expect(block()).toBe('[ ] milk')
        return
      }
      tasks.setTask.mockClear()
      act(() => void editor.commands.setTextSelection(3))
      expect(pressIn(editor, 'Enter')).toBe(true)
      expect(tasks.setTask).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'TODO')
    })

    it('is the last one typed', async () => {
      const { tasks, editor, type } = open('milk')
      const settles: Array<() => void> = []
      tasks.setTask.mockImplementation(() => new Promise<void>((done) => settles.push(done)))
      type('[ ] ')
      type('[x] ')
      await act(async () => {
        for (const settleOne of settles) settleOne()
      })
      expect(editor.state.doc.child(0).textContent).toBe('[x] milk')
    })

    it('goes to the block under the new ids it was given', async () => {
      const { editor, block, refuse } = refusable()
      for (const [was, now] of [
        [A, C],
        [C, blockId(4)],
      ] as const) {
        const rekeyed = new Map([[was, now]])
        act(() =>
          editor.view.dispatch(
            editor.state.tr
              .setNodeAttribute(0, 'blockId', now)
              .setMeta(REMOTE_PATCH, true)
              .setMeta(REKEYED, rekeyed),
          ),
        )
      }
      await refuse()
      expect(block()).toBe('[ ] milk')
    })

    it.each<[string, (editor: Editor) => unknown]>([
      [
        'is gone',
        (editor) => editor.commands.deleteRange({ from: 0, to: startOf(editor.state.doc, 1) }),
      ],
      ['is a heading by then', (editor) => editor.commands.setNode('heading', { level: 1 })],
    ])('leaves the text as it is where the block %s', async (_, change) => {
      const { editor, refuse } = refusable()
      act(() => {
        change(editor)
      })
      const { doc } = editor.state
      await refuse()
      expect(editor.state.doc.eq(doc)).toBe(true)
    })

    it('is let go with the editor', async () => {
      const { editor, refuse } = refusable()
      const { view } = editor
      const written = vi.spyOn(view, 'dispatch')
      editor.destroy()
      await refuse()
      expect(written).not.toHaveBeenCalled()
    })
  })
})

describe('Enter in a task', () => {
  /** Block A, a task in `state` holding `text`, then plain block B. */
  function taskPage(state: string, text: string) {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: state })
    const mounted = mount(
      [
        [A, 0, text],
        [B, 0, 'plain'],
      ],
      tasks,
    )
    return { tasks, editor: mounted.editor }
  }
  const made = (editor: Editor) => rowsOf(editor.state.doc)[1]?.[0] as string

  it('at the end, the block it makes is a task, unchecked', () => {
    const { tasks, editor } = taskPage('DONE', 'buy milk')
    act(() => caret(editor, 0, 'buy milk'.length))

    expect(pressIn(editor, 'Enter')).toBe(true)

    expect(rowsOf(editor.state.doc)).toEqual([
      [A, 0, 'buy milk'],
      [made(editor), 0, ''],
      [B, 0, 'plain'],
    ])
    expect(tasks.setTask.mock.calls).toEqual([[made(editor), 'TODO']])
    expect(tasks.blocks.get(A)?.todo_state).toBe('DONE')
  })

  it('in the middle, the text after the caret is a task, unchecked', () => {
    const { tasks, editor } = taskPage('DOING', 'buy milk')
    act(() => caret(editor, 0, 3))

    expect(pressIn(editor, 'Enter')).toBe(true)

    expect(rowsOf(editor.state.doc).map(([, , text]) => text)).toEqual(['buy', ' milk', 'plain'])
    expect(tasks.setTask.mock.calls).toEqual([[made(editor), 'TODO']])
  })

  it('at the start, the text keeps its block and state, and the block above is a task, unchecked', () => {
    const { tasks, editor } = taskPage('DONE', 'buy milk')
    act(() => caret(editor, 0, 0))

    expect(pressIn(editor, 'Enter')).toBe(true)

    const [above, below] = rowsOf(editor.state.doc)
    expect(below).toEqual([A, 0, 'buy milk'])
    expect(tasks.setTask.mock.calls).toEqual([[above?.[0], 'TODO']])
    expect(tasks.blocks.get(A)?.todo_state).toBe('DONE')
  })

  it('on a selected equation opens its LaTeX, and splits nothing', () => {
    const { tasks, editor } = taskPage('TODO', '$$\nx^2\n$$')
    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)))
    })

    pressIn(editor, 'Enter')

    expect(rowsOf(editor.state.doc).map(([, , text]) => text)).toEqual(['$$\nx^2\n$$', 'plain'])
    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('on a task holding only spaces leaves the list', () => {
    const { tasks, editor } = taskPage('TODO', 'buy')
    act(() => {
      editor.commands.insertContentAt({ from: posIn(editor, 0, 0), to: posIn(editor, 0, 3) }, '   ')
    })
    act(() => caret(editor, 0, 3))

    expect(pressIn(editor, 'Enter')).toBe(true)

    expect(rowsOf(editor.state.doc)).toHaveLength(2)
    expect(tasks.setTask.mock.calls).toEqual([[A, null]])
  })

  it('with a picker open is the picker’s, and with the whole page selected the editor’s', () => {
    const { tasks, editor } = taskPage('TODO', 'buy milk')
    act(() => caret(editor, 0, 'buy milk'.length))
    act(() => typeText(editor, ' [['))
    expect(pickerOpen(editor.state)).toBe(true)

    pressIn(editor, 'Enter')
    expect(rowsOf(editor.state.doc)).toHaveLength(2)

    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
    })
    expect(pressIn(editor, 'Enter')).toBe(true)
    expect(rowsOf(editor.state.doc).map(([, , md]) => md)).toEqual(['', ''])
    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('in a task’s code block is the code block’s new line, not a new block', () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { editor } = mount([[A, 0, '```\ncode\n```']], tasks)
    act(() => caret(editor, 0, 4))

    expect(pressIn(editor, 'Enter')).toBe(true)

    expect(rowsOf(editor.state.doc)).toEqual([[A, 0, '```\ncode\n\n```']])
    expect(tasks.setTask).not.toHaveBeenCalled()
  })

  it('on an empty task leaves the list: the state cleared, no block made', () => {
    const { tasks, editor } = taskPage('TODO', '')
    act(() => caret(editor, 0, 0))

    expect(pressIn(editor, 'Enter')).toBe(true)

    expect(rowsOf(editor.state.doc)).toEqual([
      [A, 0, ''],
      [B, 0, 'plain'],
    ])
    expect(tasks.setTask.mock.calls).toEqual([[A, null]])
  })

  it('again before the first one’s task is saved: an empty block leaves the list, one with text makes another task', async () => {
    const { tasks, editor } = taskPage('TODO', 'buy milk')
    const saves: Array<() => void> = []
    tasks.setTask.mockImplementation(() => new Promise<void>((resolve) => saves.push(resolve)))
    act(() => caret(editor, 0, 'buy milk'.length))
    pressIn(editor, 'Enter')
    const first = made(editor)

    act(() => typeText(editor, 'eggs'))
    pressIn(editor, 'Enter')
    const second = rowsOf(editor.state.doc)[2]?.[0] as string
    pressIn(editor, 'Enter')

    expect(rowsOf(editor.state.doc).map(([, , text]) => text)).toEqual([
      'buy milk',
      'eggs',
      '',
      'plain',
    ])
    expect(tasks.setTask.mock.calls).toEqual([
      [first, 'TODO'],
      [second, 'TODO'],
      [second, null],
    ])

    // Out of the list now, and once saved its row alone says what a block is.
    pressIn(editor, 'Enter')
    expect(rowsOf(editor.state.doc)).toHaveLength(5)
    tasks.setBlock(first, { todo_state: null })
    await act(async () => {
      for (const saved of saves) saved()
    })
    act(() => caret(editor, 1, 'eggs'.length))
    pressIn(editor, 'Enter')
    expect(rowsOf(editor.state.doc)).toHaveLength(6)
    expect(tasks.setTask).toHaveBeenCalledTimes(3)
  })

  it('the block it makes shows an unchecked marker as text where its save is refused', async () => {
    const { tasks, editor } = taskPage('DONE', 'buy milk')
    let settleWrite = (): void => {}
    tasks.setTask.mockImplementation(() => new Promise<void>((done) => (settleWrite = done)))
    act(() => caret(editor, 0, 'buy milk'.length))
    pressIn(editor, 'Enter')
    act(() => typeText(editor, 'eggs'))

    await act(async () => settleWrite())

    expect(editor.state.doc.child(0).textContent).toBe('buy milk')
    expect(editor.state.doc.child(1).textContent).toBe('[ ] eggs')
  })

  it('after a task marker typed in the block, before it is the block’s state, the block it makes is a task', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, '[ ] buy milk'],
        [B, 0, 'plain'],
      ],
      tasks,
    )
    act(() => caret(editor, 0, '[ ] buy milk'.length))

    expect(pressIn(editor, 'Enter')).toBe(true)

    expect(rowsOf(editor.state.doc).map(([, , text]) => text)).toEqual([
      '\\[ \\] buy milk',
      '',
      'plain',
    ])
    expect(tasks.setTask.mock.calls).toEqual([[made(editor), 'TODO']])
  })

  it('in a plain block is the editor’s own split, which makes no task', () => {
    const { tasks, editor } = taskPage('TODO', 'buy milk')
    act(() => caret(editor, 1, 'plain'.length))

    expect(pressIn(editor, 'Enter')).toBe(true)

    expect(rowsOf(editor.state.doc)).toHaveLength(3)
    expect(tasks.setTask).not.toHaveBeenCalled()
  })
})

describe('files pasted or dropped', () => {
  const file = () => new File(['hi'], 'notes.txt', { type: 'text/plain' })

  function paste(editor: Editor, files: File[]): boolean {
    let taken = false
    act(() => {
      const clipboardData = { files, types: [], getData: () => '' }
      const event = { clipboardData, preventDefault: () => {} } as unknown as ClipboardEvent
      taken =
        editor.view.someProp('handlePaste', (f) =>
          f(editor.view, event, editor.state.doc.slice(0, 0)),
        ) ?? false
    })
    return taken
  }

  /** A paste event with no clipboard data, as a synthetic one may come. */
  function pasteWithout(editor: Editor): boolean {
    let taken = false
    act(() => {
      const event = { clipboardData: null, preventDefault: () => {} } as unknown as ClipboardEvent
      taken =
        editor.view.someProp('handlePaste', (f) =>
          f(editor.view, event, editor.state.doc.slice(0, 0)),
        ) ?? false
    })
    return taken
  }

  function dropWithout(editor: Editor): boolean {
    let taken = false
    act(() => {
      const event = { dataTransfer: null, clientX: 1, clientY: 1 } as unknown as DragEvent
      taken =
        editor.view.someProp('handleDrop', (f) =>
          f(editor.view, event, editor.state.doc.slice(0, 0), false),
        ) ?? false
    })
    return taken
  }

  function drop(
    editor: Editor,
    files: File[],
    pos: number,
    target: Element = editor.view.dom,
  ): boolean {
    const at = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos, inside: -1 })
    let taken = false
    act(() => {
      // Every editor drop prop reads the drop; a DataTransfer answers '' for a type it lacks.
      const dataTransfer = { files, types: [], getData: () => '' }
      const event = { target, dataTransfer, clientX: 1, clientY: 1 } as unknown as DragEvent
      taken =
        editor.view.someProp('handleDrop', (f) =>
          f(editor.view, event, editor.state.doc.slice(0, 0), false),
        ) ?? false
    })
    at.mockRestore()
    return taken
  }

  it('a file pasted goes to the caret’s block; a paste with none is text', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )
    act(() => caret(editor, 1, 1))
    const pasted = file()

    expect(paste(editor, [pasted])).toBe(true)
    expect(paste(editor, [])).toBe(false)
    expect(pasteWithout(editor)).toBe(false)

    expect(tasks.attach.mock.calls).toEqual([[B, [pasted]]])
  })

  it('a file pasted over the whole page goes to its first block', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )
    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
    })
    const pasted = file()

    expect(paste(editor, [pasted])).toBe(true)

    expect(tasks.attach.mock.calls).toEqual([[A, [pasted]]])
  })

  it('a file dropped goes to the block it lands on; a drop with none is the editor’s', () => {
    const tasks = new FakeTasks()
    const { editor } = mount(
      [
        [A, 0, 'one'],
        [B, 0, 'two'],
      ],
      tasks,
    )
    const second = editor.state.doc.child(0).nodeSize
    const dropped = file()

    expect(drop(editor, [dropped], second + 3)).toBe(true)
    expect(drop(editor, [dropped], second + 1)).toBe(true)
    expect(drop(editor, [dropped], second)).toBe(true)
    // On what a block shows beside its text, the point is nearest to words of another.
    const row = editor.view.dom.querySelectorAll('[data-page-block-id]')[1] as Element
    const chip = document.createElement('i')
    row.append(chip)
    expect(drop(editor, [dropped], 1, chip)).toBe(true)
    expect(drop(editor, [], second + 3)).toBe(false)
    expect(dropWithout(editor)).toBe(false)

    expect(tasks.attach.mock.calls).toEqual([
      [B, [dropped]],
      [B, [dropped]],
      [B, [dropped]],
      [B, [dropped]],
    ])
  })

  it('a file dropped on a control is its block’s, and one on a line open in an embed is that line’s', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container, editor } = mount([[A, 0, 'one']], tasks)
    const checkbox = await findIn(blockEl(container, A), MARKER)
    const at = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: -1 })
    onTestFinished(() => at.mockRestore())
    const dropped = file()
    const dropOn = (types: string[], files: File[]) =>
      act(() => {
        fireEvent.drop(checkbox, { dataTransfer: { files, types, getData: () => '' } })
      })

    dropOn(['text/plain'], [])
    dropOn(['Files'], [dropped])
    expect(tasks.attach.mock.calls).toEqual([[A, [dropped]]])

    checkbox.parentElement?.classList.add('block-editor')
    dropOn(['Files'], [dropped])
    expect(tasks.attach).toHaveBeenCalledTimes(1)
  })

  it('a letter typed in a line open in an embed throws nothing', async () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const { container } = mount([[A, 0, 'one']], tasks)
    const checkbox = await findIn(blockEl(container, A), MARKER)
    checkbox.parentElement?.classList.add('block-editor')
    const thrown = vi.fn((e: ErrorEvent) => e.preventDefault())
    window.addEventListener('error', thrown)
    onTestFinished(() => window.removeEventListener('error', thrown))
    const typed = new InputEvent('beforeinput', { data: 'a', bubbles: true, cancelable: true })
    // As in a browser, for text that is typed.
    Object.defineProperty(typed, 'dataTransfer', { value: null })

    act(() => void checkbox.dispatchEvent(typed))

    expect(thrown).not.toHaveBeenCalled()
  })
})

describe('leadingTask', () => {
  function first(markdown: string) {
    const editor = openPage([[A, 0, markdown]])
    teardown = () => editor.destroy()
    return leadingTask(editor.state.doc.child(0))
  }

  it('reads a typed marker’s state and length, bare or after `- `', () => {
    expect(first('\\[ \\] buy milk')).toEqual({ todoState: 'TODO', length: 4 })
    expect(first('\\- \\[x\\] buy milk')).toEqual({ todoState: 'DONE', length: 6 })
    expect(first('\\[/\\] buy milk')).toEqual({ todoState: 'DOING', length: 4 })
  })

  it('reads `[] ` as a task to do at the start alone', () => {
    expect(first('\\[\\] buy milk')).toEqual({ todoState: 'TODO', length: 3 })
    expect(first('\\- \\[\\] buy milk')).toEqual({ todoState: 'TODO', length: 5 })
    expect(first('\\[ \\] fill in \\[\\] here')).toEqual({ todoState: 'TODO', length: 4 })
  })

  it('counts an inline node one character, and finds none in plain text, `TODO` or a code block', () => {
    expect(first(`\\[ \\] [[${B}]] x`)).toEqual({ todoState: 'TODO', length: 4 })
    expect(first(`\\[ \\][[${B}]] x`)).toBeNull()
    expect(first('TODO buy milk')).toBeNull()
    expect(first('buy milk')).toBeNull()
    expect(first('```\n[ ] buy milk\n```')).toBeNull()
  })
})

describe('commitPageTask', () => {
  beforeEach(() => {
    seedBlocks()
    useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  const backendState = (id: string) =>
    (dispatch('get_block', { blockId: id }) as BlockRow).todo_state

  /** Block `id` of a seeded page, saved as `markdown`; `loaded`, what it held before, if not new. */
  function saved(markdown: string, loaded: string | null = null) {
    const { pageId, ids } = seedPage(['x'])
    const id = ids[0] as string
    const rows: Row[] = [[id, 0, markdown]]
    const backend = new FakeBackend(rows, pageId)
    const editor = openPage(rows)
    const before = loaded === null ? null : openPage([[id, 0, loaded]])
    teardown = () => {
      editor.destroy()
      before?.destroy()
    }
    const save = createSaveState(pageId, treeRows(rows, pageId), editor.state.doc)
    return {
      id,
      backend,
      save,
      loaded: before?.state.doc.child(0) ?? null,
      store: createPageBlockStore(pageId),
    }
  }

  it('makes a marker typed into a new block its state, then writes the text without it', async () => {
    const { id, backend, save, loaded, store } = saved('\\[ \\] buy milk')

    const result = await commitPageTask(id, loaded, save, backend, store)

    expect(backendState(id)).toBe('TODO')
    expect(backend.live()).toEqual([[id, 0, 'buy milk']])
    expect(result).toEqual({ refs: [{ device_id: 'fake', seq: 1 }], markdown: 'buy milk' })
    expect(save.writes).toBe(1)
    // What a reread then brings is the app's own text, not a peer's.
    expect(save.saved.get(id)?.committed).toEqual(['buy milk'])
  })

  it('a marker typed into a block that held none before becomes its state', async () => {
    const { id, backend, save, loaded, store } = saved('\\[ \\] buy milk', 'buy milk')

    const result = await commitPageTask(id, loaded, save, backend, store)

    expect(backendState(id)).toBe('TODO')
    expect(result.markdown).toBe('buy milk')
  })

  it('a marker the block held before it was edited stays text', async () => {
    const { id, backend, save, loaded, store } = saved('\\[ \\] buy milk!', '\\[ \\] buy milk')

    const result = await commitPageTask(id, loaded, save, backend, store)

    expect(result).toEqual({ refs: [], markdown: '\\[ \\] buy milk!' })
    expect(backendState(id)).toBeNull()
    expect(backend.calls).toEqual([])
  })

  it('a block with no marker, none saved, or no node saved writes nothing', async () => {
    const { id, backend, save, store } = saved('buy milk', 'buy')

    expect(await commitPageTask(id, null, save, backend, store)).toEqual({
      refs: [],
      markdown: 'buy milk',
    })
    expect(await commitPageTask(C, null, save, backend, store)).toEqual({
      refs: [],
      markdown: undefined,
    })
    // A restored block, not compared since: its node is not known.
    save.saved.set(id, { node: null, markdown: '\\[ \\] buy milk' })
    expect(await commitPageTask(id, null, save, backend, store)).toEqual({
      refs: [],
      markdown: '\\[ \\] buy milk',
    })
    expect(backendState(id)).toBeNull()
    expect(backend.calls).toEqual([])
  })

  it('a refused state write says so, and the marker stays text', async () => {
    const { id, backend, save, loaded, store } = saved('\\[ \\] buy milk')
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'set_todo_state') throw new Error('database locked')
      return dispatch(cmd, args)
    })
    vi.spyOn(logger, 'error').mockImplementation(() => {})

    const result = await commitPageTask(id, loaded, save, backend, store)

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('blockTree.setTaskStateFailed'))
    expect(result).toEqual({ refs: [], markdown: '\\[ \\] buy milk' })
    expect(backendState(id)).toBeNull()
    expect(backend.live()).toEqual([[id, 0, '\\[ \\] buy milk']])
    expect(save.writes).toBe(0)
  })

  it('a refused text write keeps the state, and the text as saved', async () => {
    const { id, backend, save, loaded, store } = saved('\\[ \\] buy milk')
    backend.failing = (kind) => kind === 'edit'
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const result = await commitPageTask(id, loaded, save, backend, store)

    expect(backendState(id)).toBe('TODO')
    expect(backend.live()).toEqual([[id, 0, '\\[ \\] buy milk']])
    expect(result).toEqual({ refs: [], markdown: '\\[ \\] buy milk' })
    expect(save.writes).toBe(0)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
