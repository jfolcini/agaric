// The page writes outside `optimisticWrite`, each against a page read that
// answers with the rows from before it: the page keeps what the write left.
import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow, withOps } from '@/__tests__/fixtures'
import { type CommandReturns, deferred, deleteResp, stubInvoke } from '@/__tests__/helpers/invoke'
import { useBlockAutoCreateFirstBlock } from '@/components/block-tree/use-block-auto-create-first-block'
import {
  type DatePickerMode,
  useBlockDatePicker,
} from '@/components/block-tree/use-block-date-picker'
import { setTodoStateOnBlocks } from '@/components/block-tree/use-block-multi-select'
import { setBlockPriority } from '@/components/block-tree/use-block-properties'
import { applyContentEdit } from '@/components/block-tree/use-block-slash-commands/helpers'
import type { SlashCommandContext } from '@/components/block-tree/use-block-slash-commands/types'
import { useSlashCommandProperty } from '@/components/block-tree/use-block-slash-commands/useSlashCommandProperty'
import { useBlockZoomEmptySeed } from '@/components/block-tree/use-block-zoom-empty-seed'
import { rescheduleTask } from '@/hooks/task-dates'
import { useCheckboxSyntax } from '@/hooks/useCheckboxSyntax'
import { t } from '@/lib/i18n'
import {
  clearTaskStates,
  getPageStore,
  type PageBlockState,
  PageBlockStoreProvider,
} from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

// A zoom's empty line goes when the zoom ends, which here is the test's own unmount.
vi.mock('@/stores/empty-block-cleanup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/empty-block-cleanup')>()),
  deleteBlockIfLeakedEmpty: vi.fn(async () => false),
}))

const mockedInvoke = vi.mocked(invoke)

const Provider = PageBlockStoreProvider as unknown as (props: {
  pageId: string
}) => React.ReactElement

interface Row {
  id: string
  parent_id: string
  content: string
  todo_state: string | null
  priority: string | null
  due_date: string | null
  scheduled_date: string | null
}

let store: StoreApi<PageBlockState>
/** The page's rows as the backend holds them, which a page read answers with. */
let backend: Row[]
/** Holds each command's answer; the backend holds its write from then. */
let answer: ReturnType<typeof deferred<void>>
/** Holds the first page read's answer, which carries the rows as it was sent. */
let firstRead: ReturnType<typeof deferred<void>>
let reads: number

const shown = (): Row[] =>
  store.getState().blocks.map((b) => ({
    id: b.id,
    parent_id: b.parent_id ?? '',
    content: b.content ?? '',
    todo_state: b.todo_state ?? null,
    priority: b.priority ?? null,
    due_date: b.due_date ?? null,
    scheduled_date: b.scheduled_date ?? null,
  }))

/** Resolves once every microtask queued so far has run. */
const drained = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const without = (ids: string[]) => backend.filter((row) => !ids.includes(row.id))

const row = (id: string, fields: Partial<Row> = {}): Row => ({
  id,
  parent_id: 'PAGE_1',
  content: `text ${id}`,
  todo_state: 'TODO',
  priority: null,
  due_date: null,
  scheduled_date: null,
  ...fields,
})

/** The page as the store and the backend hold it at the start. */
function seed(rows: Row[]): void {
  backend = rows
  store.setState({
    blocks: rows.map((r, i) => makeBlock({ ...r, position: i + 1 })),
    loading: false,
  })
}

/** Lands `fields` on row `id` once the command may answer; resolves its row. */
async function lands(id: string, fields: Partial<Row>) {
  await answer.promise
  backend = backend.map((r) => (r.id === id ? { ...r, ...fields } : r))
  return makeBlockRow({ ...(backend.find((r) => r.id === id) as Row) })
}

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  render(createElement(Provider, { pageId: 'PAGE_1' }))
  store = getPageStore('PAGE_1') as StoreApi<PageBlockState>
  seed([row('A'), row('B'), row('C', { scheduled_date: '2026-01-01' })])
  answer = deferred<void>()
  firstRead = deferred<void>()
  reads = 0
  stubInvoke(mockedInvoke, {
    load_page_subtree: async (): Promise<CommandReturns['load_page_subtree']> => {
      const blocks = backend.map((r, i) => makeBlockRow({ ...r, position: i + 1 }))
      if (++reads === 1) await firstRead.promise
      return { blocks, truncated: false, total: blocks.length }
    },
    delete_block: async () => {
      await answer.promise
      backend = without(['A'])
      return deleteResp('A')
    },
    delete_blocks_by_ids: async () => {
      await answer.promise
      backend = without(['A', 'B'])
      return { deleted_count: 2, deleted_at: 0, affected_page_ids: [], op_refs: [] }
    },
    move_blocks_batch: async () => {
      await answer.promise
      const [a, b, c] = backend as [Row, Row, Row]
      backend = [c, a, b]
      return {
        moves: ['A', 'B'].map((id, i) => ({
          block_id: id,
          new_parent_id: 'PAGE_1',
          new_position: i + 2,
        })),
        op_refs: [],
      }
    },
    create_block: async ({ parentId }) => {
      await answer.promise
      const created = row('NEW', { parent_id: parentId as string, content: '', todo_state: null })
      const at = backend.findIndex((r) => r.id === parentId) + 1
      backend = [...backend.slice(0, at), created, ...backend.slice(at)]
      return { ...makeBlockRow({ ...created }), op_refs: [] }
    },
    edit_block: async ({ blockId, toText }) => ({
      ...(await lands(blockId as string, { content: toText as string })),
      op_refs: [],
    }),
    set_todo_state: async ({ blockId, state }) => ({
      ...(await lands(blockId as string, { todo_state: state as string })),
      op_refs: [],
    }),
    set_priority: async ({ blockId, level }) =>
      withOps(await lands(blockId as string, { priority: level as string })),
    set_property: async ({ blockId, key, value }) => ({
      ...(await lands(blockId as string, {
        [key as string]: (value as { value_text: string }).value_text,
      })),
      op_refs: [],
    }),
    set_due_date: async ({ blockId, date }) =>
      withOps(await lands(blockId as string, { due_date: date as string })),
    set_scheduled_date: async ({ blockId, date }) =>
      withOps(await lands(blockId as string, { scheduled_date: date as string })),
    set_property_batch: async ({ blockIds, key, value }) => {
      await lands((blockIds as string[])[0] as string, { [key as string]: value })
      return { updated: 1, op_refs: [] }
    },
    get_block: ({ blockId }) => makeBlockRow({ ...(backend.find((r) => r.id === blockId) as Row) }),
    set_todo_state_batch: async ({ blockIds, state }) => {
      await answer.promise
      backend = backend.map((r) =>
        (blockIds as string[]).includes(r.id) ? { ...r, todo_state: state as string | null } : r,
      )
      return { updated: 2, op_refs: [] }
    },
  })
})

afterEach(() => {
  cleanup()
  useSpaceStore.setState({ currentSpaceId: null })
})

/** A slash command's context on block A, whose editor is elsewhere. */
const slashContext = () =>
  ({
    blockId: 'A',
    rootParentId: 'PAGE_1',
    rovingEditor: { editor: null, mount: vi.fn(), activeBlockId: null },
    pageStore: store,
    t,
  }) as unknown as SlashCommandContext

async function slash(id: string): Promise<void> {
  const { result } = renderHook(() => useSlashCommandProperty())
  await result.current.exact[id]?.(slashContext(), { id, label: id })
}

/** Picks a date for block A in the picker of `mode`. */
function pickDate(mode: DatePickerMode): Promise<void> {
  const { result } = renderHook(() =>
    useBlockDatePicker({
      focusedBlockId: 'A',
      rootParentId: 'PAGE_1',
      pageStore: store,
      rovingEditor: { editor: null },
      registerCreatedPage: vi.fn(),
      t,
    }),
  )
  act(() => result.current.setDatePickerMode(mode))
  return act(() => result.current.handleDatePick(new Date(2026, 0, 5)))
}

/** Types a checkbox at block A's start, which has no promise of its own. */
async function typeCheckbox(): Promise<void> {
  const { result } = renderHook(() =>
    useCheckboxSyntax({ focusedBlockId: 'A', pageStore: store, t }),
  )
  result.current('DOING')
  await answer.promise
  await drained()
}

const WRITES: [string, () => Promise<unknown>][] = [
  ['remove', () => store.getState().remove('A')],
  ['removeMany', () => store.getState().removeMany(['A', 'B'])],
  ['moveBlocks', () => store.getState().moveBlocks(['A', 'B'], 'PAGE_1', 1)],
  ['edit', () => store.getState().edit('A', 'typed')],
  ['setTodoStateOnBlocks', () => setTodoStateOnBlocks(store, 'PAGE_1', ['A', 'B'], 'DONE', t)],
  ['clearTaskStates', () => clearTaskStates(store, ['A', 'B'])],
  ['setBlockPriority', () => setBlockPriority(store, 'PAGE_1', 'A', '1')],
  ['/priority', () => slash('priority-high')],
  ['/doing', () => slash('doing')],
  ['a slash command on the text', () => applyContentEdit(slashContext(), 'typed', 'x')],
  ['a typed checkbox', typeCheckbox],
  ['a picked due date', () => pickDate('due')],
  ['a picked scheduled date', () => pickDate('schedule')],
  ['a rescheduled due date', () => rescheduleTask({ id: 'A' }, { due_date: '2026-01-05' })],
  [
    'a rescheduled scheduled date',
    () => rescheduleTask({ id: 'C' }, { scheduled_date: '2026-01-05' }),
  ],
]

describe.each(WRITES)('%s against a load', (_name, write) => {
  it('outlasts a read sent before it that answers after it', async () => {
    const before = shown()
    const load = store.getState().load()
    await vi.waitFor(() => expect(reads).toBe(1))
    const written = write()
    answer.resolve()
    await written
    firstRead.resolve()
    await load

    expect(shown()).toEqual(backend)
    expect(shown()).not.toEqual(before)
  })

  it('outlasts a load that starts while its command is in flight', async () => {
    const before = shown()
    const written = write()
    await drained()
    const load = store.getState().load()
    await drained()
    answer.resolve()
    await written
    firstRead.resolve()
    await load

    expect(shown()).toEqual(backend)
    expect(shown()).not.toEqual(before)
  })
})

describe('the empty block a view starts with, against a page read from before it', () => {
  it.each<[string, Row[], () => void]>([
    [
      'an empty page',
      [],
      () =>
        useBlockAutoCreateFirstBlock({
          enabled: true,
          loading: false,
          blocksLength: 0,
          rootParentId: 'PAGE_1',
          pageStore: store,
          t,
        }),
    ],
    [
      'a zoomed block without children',
      [row('A'), row('B')],
      () =>
        useBlockZoomEmptySeed({
          enabled: true,
          loading: false,
          zoomedBlockId: 'A',
          zoomRootHasChildren: false,
          pageStore: store,
          t,
        }),
    ],
  ])('stays on %s', async (_what, rows, useSeed) => {
    seed(rows)
    const load = store.getState().load()
    await vi.waitFor(() => expect(reads).toBe(1))
    renderHook(useSeed)
    answer.resolve()
    await drained()
    firstRead.resolve()
    await load

    expect(shown()).toEqual(backend)
    expect(shown()).toHaveLength(rows.length + 1)
  })
})
