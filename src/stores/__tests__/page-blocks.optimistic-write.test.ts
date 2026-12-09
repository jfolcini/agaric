// `optimisticWrite` (`page-blocks-optimistic.ts`): one test per rule it
// carries for its writers, each an interleaving a deferred promise drives.
import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { type CommandReturns, deferred, stubInvoke } from '@/__tests__/helpers/invoke'
import { createPageBlockStore, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

let store: StoreApi<PageBlockState>

/** The task states the backend holds, which a page read answers with. */
let backend: Map<string, string | null>
let reads: number
/** Holds the answer of the first page read, when a test sets it. */
let firstRead: Promise<void> | null

const NEXT: Record<string, string> = { TODO: 'DOING', DOING: 'DONE' }

const stateOf = (id: string) => store.getState().blocksById.get(id)?.todo_state
const ids = () => store.getState().blocks.map((b) => b.id)

/**
 * Step block `id` to its next task state, as a toggle does. Its command
 * answers as `answer` settles, and the backend holds the state from then.
 * Resolves the state sent, or `'refused'`; `sent` lists the commands in order.
 */
function step(id: string, answer: Promise<unknown>, sent: string[] = []): Promise<string> {
  return store.getState().optimisticWrite(id, (state) => {
    const next = NEXT[state.blocksById.get(id)?.todo_state ?? ''] ?? null
    return {
      patch: { todo_state: next },
      send: async () => {
        sent.push(`${id}:${next}`)
        await answer
        backend.set(id, next)
      },
      commit: () => String(next),
      failed: () => 'refused',
    }
  })
}

/** Resolves once every microtask queued so far has run. */
const drained = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** Swap the page's first two blocks, as `moveUp` does on the second. */
function swap(answer: Promise<unknown>): Promise<string> {
  return store.getState().optimisticWrite(ids()[1] as string, () => ({
    splice: ({ blocks }) => ({
      blocks: [blocks[1], blocks[0], ...blocks.slice(2)] as PageBlockState['blocks'],
      touchedIds: [],
    }),
    send: () => answer,
    commit: () => 'moved',
    failed: () => 'refused',
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  store = createPageBlockStore('PAGE_1')
  backend = new Map([
    ['A', 'TODO'],
    ['B', 'TODO'],
  ])
  store.setState({
    blocks: [...backend].map(([id, todo_state], i) =>
      makeBlock({ id, parent_id: 'PAGE_1', todo_state, position: i + 1 }),
    ),
  })
  reads = 0
  firstRead = null
  stubInvoke(mockedInvoke, {
    load_page_subtree: async (): Promise<CommandReturns['load_page_subtree']> => {
      reads++
      const blocks = [...backend].map(([id, todo_state], i) =>
        makeBlockRow({ id, parent_id: 'PAGE_1', todo_state, position: i + 1 }),
      )
      if (reads === 1 && firstRead) await firstRead
      return { blocks, truncated: false, total: blocks.length }
    },
  })
})

afterEach(() => {
  useSpaceStore.setState({ currentSpaceId: null })
})

describe('optimisticWrite', () => {
  it('shows the write and sends its command before the caller’s next line', () => {
    const sent: string[] = []
    void step('A', deferred<void>().promise, sent)

    expect(stateOf('A')).toBe('DOING')
    expect(sent).toEqual(['A:DOING'])
  })

  it('shows a block’s next write as promptly once the one before it has settled', async () => {
    const sent: string[] = []
    await step('A', Promise.resolve(), sent)
    // The settled write is out of the queue, a microtask after it resolved.
    await Promise.resolve()

    void step('A', deferred<void>().promise, sent)

    expect(stateOf('A')).toBe('DONE')
    expect(sent).toEqual(['A:DOING', 'A:DONE'])
  })

  it('runs the writes to one block one at a time, and those to another block at once', async () => {
    const first = deferred<void>()
    const sent: string[] = []
    void step('A', first.promise, sent)
    const second = step('A', Promise.resolve(), sent)
    const other = step('B', Promise.resolve(), sent)

    await expect(other).resolves.toBe('DOING')
    // A's second command waits for its first; B's did not.
    expect(sent).toEqual(['A:DOING', 'B:DOING'])

    first.resolve()
    await expect(second).resolves.toBe('DONE')
    expect(sent).toEqual(['A:DOING', 'B:DOING', 'A:DONE'])
  })

  it('plans a write on the state the one before it left, not the state at its call', async () => {
    const first = deferred<void>()
    const refused = step('A', first.promise)
    // Called while A shows DOING, which the first write is about to take back.
    const second = step('A', Promise.resolve())

    first.reject(new Error('locked'))
    await expect(refused).resolves.toBe('refused')

    // From TODO, as the rollback left it; DONE would be a step from the
    // DOING that was never written.
    await expect(second).resolves.toBe('DOING')
    expect(stateOf('A')).toBe('DOING')
  })

  it('sends nothing for a plan that skips, and holds no load', async () => {
    const skipped = store.getState().optimisticWrite('A', () => ({ skip: 'nothing to do' }))

    await expect(skipped).resolves.toBe('nothing to do')
    void store.getState().load()
    await vi.waitFor(() => expect(reads).toBe(1))
  })

  it('holds no load for a write whose splice throws', async () => {
    const thrown = store.getState().optimisticWrite('A', () => ({
      splice: () => {
        throw new Error('no such slot')
      },
      send: () => Promise.resolve(),
      commit: () => 'moved',
      failed: () => 'refused',
    }))

    await expect(thrown).rejects.toThrow('no such slot')
    void store.getState().load()
    await vi.waitFor(() => expect(reads).toBe(1))
  })

  describe('against a load', () => {
    it('a load that starts while the command is in flight reads once it has answered', async () => {
      const answer = deferred<void>()
      const write = step('A', answer.promise)
      const load = store.getState().load()
      await drained()

      // Not yet read: a snapshot now would carry the state from before the write.
      expect(reads).toBe(0)

      answer.resolve()
      await Promise.all([write, load])
      expect(reads).toBe(1)
      expect(stateOf('A')).toBe('DOING')
    })

    it('a load whose snapshot was read before the write began reads again', async () => {
      const read = deferred<void>()
      firstRead = read.promise
      const load = store.getState().load()
      await vi.waitFor(() => expect(reads).toBe(1))
      const answer = deferred<void>()
      const write = step('A', answer.promise)

      // The first snapshot, read before the write, lands while its command is in flight.
      read.resolve()
      await drained()
      expect(stateOf('A')).toBe('DOING')

      answer.resolve()
      await Promise.all([write, load])
      expect(reads).toBe(2)
      expect(stateOf('A')).toBe('DOING')
    })

    it('lets loads go before the commit, which may load', async () => {
      const reloaded = store.getState().optimisticWrite('A', () => ({
        send: async () => {
          backend.set('A', 'DONE')
        },
        commit: () => store.getState().load(),
        failed: () => undefined,
      }))

      await vi.waitFor(() => expect(reads).toBe(1))
      await reloaded
      expect(stateOf('A')).toBe('DONE')
    })
  })

  describe('a refused patch', () => {
    it('puts back what it replaced', async () => {
      await expect(step('A', Promise.reject(new Error('locked')))).resolves.toBe('refused')

      expect(stateOf('A')).toBe('TODO')
    })

    it('spares a newer write of the same field', async () => {
      const answer = deferred<void>()
      const write = step('A', answer.promise)
      // Another writer's value lands while the command is in flight.
      store.setState((s) => ({
        blocks: s.blocks.map((b) => (b.id === 'A' ? { ...b, todo_state: 'CANCELLED' } : b)),
      }))

      answer.reject(new Error('locked'))
      await expect(write).resolves.toBe('refused')

      expect(stateOf('A')).toBe('CANCELLED')
    })

    it('is put back beside a write to another field of the block', async () => {
      const answer = deferred<void>()
      const write = step('A', answer.promise)
      store.setState((s) => ({
        blocks: s.blocks.map((b) => (b.id === 'A' ? { ...b, priority: '1' } : b)),
      }))

      answer.reject(new Error('locked'))
      await expect(write).resolves.toBe('refused')

      expect(store.getState().blocksById.get('A')).toMatchObject({
        todo_state: 'TODO',
        priority: '1',
      })
    })
  })

  describe('a refused splice', () => {
    it('puts the page back as it was, object for object, when nothing else wrote it', async () => {
      const before = store.getState()
      const answer = deferred<void>()
      const write = swap(answer.promise)
      expect(ids()).toEqual(['B', 'A'])

      answer.reject(new Error('locked'))
      await expect(write).resolves.toBe('refused')

      expect(store.getState().blocks).toBe(before.blocks)
      expect(store.getState().blocksById).toBe(before.blocksById)
      expect(reads).toBe(0)
    })

    it('reloads when another write landed meanwhile, instead of dropping it', async () => {
      const answer = deferred<void>()
      const write = swap(answer.promise)
      // A block the pre-swap snapshot does not hold lands while the command is in flight.
      backend.set('C', null)
      store.setState((s) => ({
        blocks: [...s.blocks, makeBlock({ id: 'C', parent_id: 'PAGE_1', position: 3 })],
      }))

      answer.reject(new Error('locked'))
      await expect(write).resolves.toBe('refused')

      expect(reads).toBe(1)
      expect(ids()).toEqual(['A', 'B', 'C'])
    })
  })

  it('keeps what a landed command wrote when its commit throws, and runs the next write', async () => {
    const thrown = store.getState().optimisticWrite('A', () => ({
      patch: { todo_state: 'DOING' },
      send: () => Promise.resolve(),
      commit: () => {
        throw new Error('commit failed')
      },
      failed: () => 'refused',
    }))
    const next = step('A', Promise.resolve())

    await expect(thrown).rejects.toThrow('commit failed')
    await expect(next).resolves.toBe('DONE')
    expect(stateOf('A')).toBe('DONE')
  })
})
