/**
 * Which change `Ctrl+Z` outside a block takes: the newest since the screen came up, whichever page
 * it was written on. On the real stores over the tauri-mock backend.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  answerInvokeFromMock,
  mockInvokeCommands,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { recordOffPage } from '@/hooks/undo-message'
import { performPageUndo, useUndoShortcuts } from '@/hooks/useUndoShortcuts'
import type { OpRef, UndoResult } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore, withoutStep } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

const { PAGE_GETTING_STARTED, PAGE_QUICK_NOTES, BLOCK_GS_1, BLOCK_GS_2, BLOCK_GS_3 } = SEED_IDS

const textOf = (blockId: string) =>
  (dispatch('get_block', { blockId }) as { content: string }).content
const texts = () => [textOf(BLOCK_GS_1), textOf(BLOCK_GS_2)]
const said = () => vi.mocked(toast).mock.calls.map(([text]) => text)

/** Answer the commands in `handlers` so, and every other one from the mock. */
const answerWith = (handlers: TypedInvokeHandlers) =>
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands(handlers, {
      fallback: async (command, args) => dispatch(command, args as Record<string, unknown>),
    }),
  )

const tick = () => vi.setSystemTime(Date.now() + 1_000)

/** Rewrite `blockId` in a list, as one step of `pageId`'s. */
function write(pageId: string, blockId: string, toText: string): void {
  const { op_refs } = dispatch('edit_block', { blockId, toText }) as { op_refs: OpRef[] }
  recordOffPage([pageId], op_refs)
  tick()
}

/** Press Ctrl and `key` on the page, and let the step it takes finish. */
const press = (key: string) =>
  act(async () => {
    fireEvent.keyDown(document, { key, ctrlKey: true })
    await vi.waitFor(() => new Promise((resolve) => setTimeout(resolve, 0)))
  })

const openPage = (pageId: string) => {
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId, title: 'A page' }], label: '' }],
    activeTabIndex: 0,
  })
  useNavigationStore.setState({ currentView: 'page-editor' })
}
const showJournal = (mode: 'daily' | 'weekly' | 'agenda', day: number) => {
  useJournalStore.setState({ mode, currentDate: new Date(2026, 11, day) })
  useNavigationStore.setState({ currentView: 'journal' })
}

let before: string[]
let unmount: () => void

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 29, 12) })
  await answerInvokeFromMock(vi.mocked(invoke))
  before = texts()
  useUndoStore.setState({ pages: new Map(), undone: new Set() })
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  useNavigationStore.setState({ currentView: 'pages' })
  ;({ unmount } = renderHook(() => useUndoShortcuts()))
  tick()
})

afterEach(() => {
  unmount()
  vi.useRealTimers()
})

describe('Ctrl+Z takes the newest change of the view (#8019)', () => {
  it('takes changes of two pages back newest first, and redoes them in their order', async () => {
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    write(PAGE_QUICK_NOTES, BLOCK_GS_2, 'two')

    await press('z')
    expect(texts()).toEqual(['one', before[1]])
    tick()
    await press('z')
    expect(texts()).toEqual(before)
    tick()
    await press('y')
    expect(texts()).toEqual(['one', before[1]])
    tick()
    await press('y')
    expect(texts()).toEqual(['one', 'two'])
  })

  it('takes them one at a time when the presses come faster than the answers', async () => {
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    write(PAGE_QUICK_NOTES, BLOCK_GS_2, 'two')

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    await press('z')
    await vi.waitFor(() => expect(texts()).toEqual(before))
  })

  it('goes before the page that is open', async () => {
    openPage(PAGE_GETTING_STARTED)
    tick()
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    write(PAGE_QUICK_NOTES, BLOCK_GS_2, 'two')

    await press('z')
    expect(texts()).toEqual(['one', before[1]])
  })

  it.each<[string, () => void, () => void]>([
    ['view', () => {}, () => useNavigationStore.setState({ currentView: 'trash' })],
    ['page', () => openPage(PAGE_GETTING_STARTED), () => openPage(PAGE_QUICK_NOTES)],
    ['day', () => showJournal('daily', 29), () => showJournal('daily', 28)],
    ['journal view', () => showJournal('daily', 29), () => showJournal('agenda', 29)],
    ['week', () => showJournal('weekly', 29), () => showJournal('weekly', 15)],
    ['space', () => {}, () => useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })],
  ])('leaves what was done before another %s came up', async (_what, show, showNext) => {
    show()
    tick()
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    showNext()
    tick()

    await press('z')
    expect(texts()).toEqual(['one', before[1]])
  })

  it.each<[string, () => void, () => void]>([
    [
      'another day of the week shown',
      () => showJournal('weekly', 29),
      () => showJournal('weekly', 30),
    ],
    ['a tab behind another view', () => {}, () => useTabsStore.setState({ tabs: [] })],
  ])('still takes what was done before %s was picked', async (_what, show, pick) => {
    show()
    tick()
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    pick()
    tick()

    await press('z')
    expect(texts()).toEqual(before)
  })

  it('drops a press still waiting when a page comes up', async () => {
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    await act(() => Promise.resolve())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    openPage(PAGE_QUICK_NOTES)
    await press('x')
    expect(texts()).toEqual(before)
    expect(said()).toEqual([expect.stringContaining('Undid edit')])
  })

  it('redoes right behind an undo that is still on its way', async () => {
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    expect(fireEvent.keyDown(document, { key: 'y', ctrlKey: true })).toBe(false)
    await vi.waitFor(() => expect(said().at(-1)).toContain('Redid edit'))
    expect(texts()).toEqual(['one', before[1]])
  })

  it('waits for a change that shows but is not recorded yet, whichever page it is on', async () => {
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    const recorded = holdUndo(PAGE_QUICK_NOTES)

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    await act(() => Promise.resolve())
    write(PAGE_QUICK_NOTES, BLOCK_GS_2, 'two')
    recorded()
    await vi.waitFor(() => expect(said()).toHaveLength(1))
    expect(texts()).toEqual(['one', before[1]])
  })

  it('waits for the first change of the view as well', async () => {
    const recorded = holdUndo(PAGE_GETTING_STARTED)
    expect(fireEvent.keyDown(document, { key: 'z', ctrlKey: true })).toBe(false)
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    recorded()
    await vi.waitFor(() => expect(texts()).toEqual(before))
  })

  it.each([
    ['the page that is open', () => openPage(PAGE_GETTING_STARTED)],
    ['the journal', () => showJournal('daily', 29)],
  ])('redoes nothing of %s once another page changed since the undo', async (_what, show) => {
    show()
    tick()
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    await press('z')
    tick()
    write(PAGE_QUICK_NOTES, BLOCK_GS_2, 'two')
    const messages = said().length

    await press('y')
    expect(texts()).toEqual([before[0], 'two'])
    expect(said()).toHaveLength(messages)
  })

  it('waits for the last of two undos asked for at once', async () => {
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    write(PAGE_QUICK_NOTES, BLOCK_GS_2, 'two')
    write(PAGE_GETTING_STARTED, BLOCK_GS_3, 'three')
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    const [change] = useUndoStore.getState().pages.get(PAGE_QUICK_NOTES)?.undoStack ?? []
    answerWith({
      undo_op: async (args) => {
        if ((args as { opRef: OpRef }).opRef.seq === change?.refs?.[0]?.seq) await held
        return dispatch('undo_op', args) as UndoResult
      },
    })

    await act(async () => {
      const first = performPageUndo(PAGE_GETTING_STARTED)
      const second = performPageUndo(PAGE_QUICK_NOTES)
      await first
      fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
      answer()
      await second
    })
    await vi.waitFor(() => expect(texts()).toEqual(before))
  })

  it('leaves the key to the browser with nothing to take outside the journal, and says nothing', async () => {
    expect(fireEvent.keyDown(document, { key: 'z', ctrlKey: true })).toBe(true)
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    await press('z')
    expect(said()).toEqual([expect.stringContaining('Undid edit')])
  })

  it('takes nothing older than a change that has no undo, not from the open page either', async () => {
    openPage(PAGE_GETTING_STARTED)
    useUndoStore.getState().beginVisit(PAGE_GETTING_STARTED)
    tick()
    write(PAGE_GETTING_STARTED, BLOCK_GS_1, 'one')
    await withoutStep(Promise.resolve())
    tick()
    await press('z')
    await press('y')
    expect(texts()).toEqual(['one', before[1]])
    expect(said()).toEqual([
      'Nothing to undo or redo in this view.',
      'Nothing to undo or redo in this view.',
    ])

    write(PAGE_GETTING_STARTED, BLOCK_GS_2, 'two')
    await press('z')
    await press('z')
    expect(texts()).toEqual(['one', before[1]])
  })

  it('follows no view once it is gone', () => {
    const { viewStart } = useUndoStore.getState()
    unmount()
    useNavigationStore.setState({ currentView: 'trash' })
    expect(useUndoStore.getState().viewStart).toBe(viewStart)
  })
})

describe('the name links show for a page after a step (#8019)', () => {
  const status = () => useResolveStore.getState().resolveStatus(PAGE_QUICK_NOTES)
  beforeEach(() => useResolveStore.getState().set(PAGE_QUICK_NOTES, 'Quick Notes', false))

  it('is a deleted page’s once its delete is redone', async () => {
    const { op_refs } = dispatch('delete_block', { blockId: PAGE_QUICK_NOTES }) as {
      op_refs: OpRef[]
    }
    recordOffPage([PAGE_QUICK_NOTES], op_refs)
    tick()
    await press('z')
    tick()
    expect(status()).toBe('active')
    await press('y')
    expect(status()).toBe('deleted')
  })

  it('stays when the page cannot be read', async () => {
    write(PAGE_QUICK_NOTES, BLOCK_GS_1, 'one')
    answerWith({ get_block: () => Promise.reject({ kind: 'internal', message: 'no answer' }) })
    await press('z')
    expect(texts()).toEqual(before)
    expect(status()).toBe('active')
  })
})
