// The page writes outside `optimisticWrite`, each against a page read that
// answers with the rows from before it: the page keeps what the write left.
import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { type CommandReturns, deferred, deleteResp, stubInvoke } from '@/__tests__/helpers/invoke'
import { setTodoStateOnBlocks } from '@/components/block-tree/use-block-multi-select'
import { t } from '@/lib/i18n'
import { clearTaskStates, createPageBlockStore, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

interface Row {
  id: string
  content: string
  todo_state: string | null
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
    content: b.content ?? '',
    todo_state: b.todo_state ?? null,
  }))

/** Resolves once every microtask queued so far has run. */
const drained = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const without = (ids: string[]) => backend.filter((row) => !ids.includes(row.id))

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  backend = ['A', 'B', 'C'].map((id) => ({ id, content: `text ${id}`, todo_state: 'TODO' }))
  store = createPageBlockStore('PAGE_1')
  store.setState({
    blocks: backend.map((row, i) => makeBlock({ ...row, parent_id: 'PAGE_1', position: i + 1 })),
  })
  answer = deferred<void>()
  firstRead = deferred<void>()
  reads = 0
  stubInvoke(mockedInvoke, {
    load_page_subtree: async (): Promise<CommandReturns['load_page_subtree']> => {
      const blocks = backend.map((row, i) =>
        makeBlockRow({ ...row, parent_id: 'PAGE_1', position: i + 1 }),
      )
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
    edit_block: async () => {
      await answer.promise
      backend = backend.map((row) => (row.id === 'A' ? { ...row, content: 'typed' } : row))
      return { ...makeBlockRow({ id: 'A', content: 'typed' }), op_refs: [] }
    },
    set_todo_state_batch: async ({ blockIds, state }) => {
      await answer.promise
      backend = backend.map((row) =>
        (blockIds as string[]).includes(row.id)
          ? { ...row, todo_state: state as string | null }
          : row,
      )
      return { updated: 2, op_refs: [] }
    },
  })
})

afterEach(() => {
  useSpaceStore.setState({ currentSpaceId: null })
})

const WRITES: [string, () => Promise<unknown>][] = [
  ['remove', () => store.getState().remove('A')],
  ['removeMany', () => store.getState().removeMany(['A', 'B'])],
  ['moveBlocks', () => store.getState().moveBlocks(['A', 'B'], 'PAGE_1', 1)],
  ['edit', () => store.getState().edit('A', 'typed')],
  ['setTodoStateOnBlocks', () => setTodoStateOnBlocks(store, 'PAGE_1', ['A', 'B'], 'DONE', t)],
  ['clearTaskStates', () => clearTaskStates(store, ['A', 'B'])],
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
