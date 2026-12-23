/**
 * `PageBlockState.optimisticWrite`: the one path for a write that shows a
 * block's new state before its command answers. Rules it carries, each broken
 * by a hand-written writer before: the per-block queue, the
 * snapshot read inside the queued run, the holds on loads and on undo, and the
 * rollback that spares a newer write.
 */

import type { StoreApi } from 'zustand'

import type { FlatBlock } from '@/lib/tree-utils'
import { withFields } from '@/stores/page-blocks-map'
import { applyProvisionalMove, rollbackProvisionalMove } from '@/stores/page-blocks-move'
import type { OptimisticWrite, PageBlockState } from '@/stores/page-blocks-types'
import { holdUndo } from '@/stores/undo-holds'

interface OptimisticWriteDeps {
  /** The raw initializer `set`, which keeps `blocksById` itself. */
  set: StoreApi<PageBlockState>['setState']
  get: () => PageBlockState
  holdLoads: PageBlockState['holdLoads']
  /** What a write to the block waits for before it goes out, or `null`. */
  inTurn: (blockId: string) => Promise<unknown> | null
}

export function createOptimisticWrite({
  set,
  get,
  holdLoads,
  inTurn,
}: OptimisticWriteDeps): PageBlockState['optimisticWrite'] {
  /**
   * Each block's last write in flight. A writer reads its block's slot or
   * state before its command, so two quick presses would compute both requests
   * from one snapshot; chained, the second reads what the first left. Writes
   * to different blocks stay concurrent.
   */
  const queue = new Map<string, Promise<unknown>>()
  function enqueue<T>(blockId: string, run: () => Promise<T>): Promise<T> {
    const prev = queue.get(blockId)
    // With nothing in flight, run synchronously: a lone write shows, and
    // sends its command, before its caller's next line. A predecessor that
    // rejected does not strand the queue.
    const next: Promise<T> = prev ? prev.then(run, run) : run()
    queue.set(blockId, next)
    // Drop the tail once it settles, so an idle block retains no promise.
    const forget = () => {
      if (queue.get(blockId) === next) queue.delete(blockId)
    }
    void next.then(forget, forget)
    return next
  }

  /**
   * Set `fields` on the block. The returned function puts back what they
   * replaced, unless a newer write has replaced one of them since.
   */
  function patch(blockId: string, fields: Partial<FlatBlock>): () => void {
    const before = get().blocksById.get(blockId)
    if (before === undefined) return () => undefined
    const keys = Object.keys(fields) as Array<keyof FlatBlock>
    const replaced = Object.fromEntries(keys.map((key) => [key, before[key]]))
    set((state) => withFields(state, blockId, fields))
    return () =>
      set((state) => {
        const live = state.blocksById.get(blockId)
        if (live === undefined || keys.some((key) => live[key] !== fields[key])) return {}
        return withFields(state, blockId, replaced)
      })
  }

  return function optimisticWrite<Answer, Result>(
    blockId: string,
    plan: (state: PageBlockState) => OptimisticWrite<Answer, Result> | { skip: Result },
  ): Promise<Result> {
    const recorded = holdUndo(get().rootParentId)
    return enqueue(blockId, async () => {
      const write = plan(get())
      if ('skip' in write) return write.skip
      let rollback: () => void | Promise<void>
      let commit: (answer: Answer) => Result | Promise<Result>
      if ('splice' in write) {
        const spliced = applyProvisionalMove(set, blockId, write.splice)
        rollback = () => rollbackProvisionalMove(set, get, spliced)
        commit = (answer) => write.commit(answer, spliced)
      } else {
        rollback = write.patch ? patch(blockId, write.patch) : () => undefined
        commit = write.commit
      }
      // After the write shows, in the same tick: a splice that throws leaves
      // no hold behind.
      const release = holdLoads()
      let answer: Answer
      try {
        const turn = inTurn(blockId)
        if (turn) await turn
        answer = await write.send()
      } catch (err) {
        // Loads go first: a rollback may load, and would wait on its own hold.
        release()
        await rollback()
        return write.failed(err)
      }
      // Outside the `try`: the command has landed, so a commit that throws
      // must not roll it back. Loads go first here too, as a commit may load.
      release()
      return commit(answer)
    }).finally(recorded)
  }
}
