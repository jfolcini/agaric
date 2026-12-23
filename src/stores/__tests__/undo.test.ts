import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UNDO_GROUP_WINDOW_MS } from '@/lib/constants'
import {
  isWithinUndoGroup,
  latestUndoEntry,
  MAX_COALESCED_UNDO_REFS,
  MAX_REDO_STACK,
  MAX_REVERT_OPS,
  MAX_UNDO_STACK,
  NOTHING_LEFT,
  useUndoStore,
} from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

// The undo store reverts an entire Ctrl+Z group through a SINGLE
// `undoPageGroup` IPC (one IMMEDIATE tx) instead of the old `findUndoGroup` +
// N-call loop. Entries whose refs were captured at
// `onNewAction` time are reverted by exact ref instead (`undoOp` for a single
// op, ONE atomic `undoOps` for a coalesced group); `undoPageGroup` remains
// the positional fallback for ref-less entries and pre-tracking history.
// `listPageHistory` backs `undoDeleteOf`, moved in from
// SortableBlock's old `undoSwipeDelete`.
// The store calls `commands.*` from `@/lib/bindings` directly; the
// spies resolve the `{ status: 'ok', data }` envelope `unwrap` expects.
const spies = vi.hoisted(() => ({
  undoPageGroup: vi.fn(),
  undoOp: vi.fn(),
  undoOps: vi.fn(),
  redoPageOp: vi.fn(),
  listPageHistory: vi.fn(),
}))

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return { ...actual, commands: { ...actual.commands, ...spies } }
})

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// `announce` touches a singleton DOM node; mock it so store tests stay
// DOM-side-effect-free (matches the `vi.mock('@/lib/announcer', ...)`
// convention used throughout the component test suites).
vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

import { toast } from 'sonner'

import { announce } from '@/lib/announcer'
import type { HistoryEntry, OpRef, PageResponse } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

const mockedUndoPageGroup = spies.undoPageGroup
const mockedUndoOp = spies.undoOp
const mockedUndoOps = spies.undoOps
const mockedRedoPageOp = spies.redoPageOp
const mockedListPageHistory = spies.listPageHistory
const mockedAnnounce = vi.mocked(announce)

const ok = <T>(data: T) => ({ status: 'ok' as const, data })
const mockedLogger = vi.mocked(logger)
const mockedToastWarning = vi.mocked(toast.warning)
const mockedToastError = vi.mocked(toast.error)
const mockedToastDefault = vi.mocked(toast)

/** Helper — build a mock UndoResult. */
function makeUndoResult(
  overrides: Partial<{
    deviceId: string
    seq: number
    newSeq: number
    isRedo: boolean
  }> = {},
) {
  const deviceId = overrides.deviceId ?? 'device1'
  const seq = overrides.seq ?? 1
  const newSeq = overrides.newSeq ?? seq + 1
  return {
    reversed_op: { device_id: deviceId, seq },
    new_op_ref: { device_id: deviceId, seq: newSeq },
    new_op_type: 'edit_block',
    reversed_op_type: 'edit_block',
    block_id: null as string | null,
    is_redo: overrides.isRedo ?? false,
  }
}

/**
 * Helper — build a group response (newest-first, as the backend returns). Seqs
 * descend from `newestSeq` so `group[0]` is the newest reverted op.
 */
function makeGroup(newestSeq: number, size: number, deviceId = 'device1') {
  return Array.from({ length: size }, (_, i) =>
    makeUndoResult({ deviceId, seq: newestSeq - i, newSeq: 1000 + i }),
  )
}

/** When the visit to each open page began. */
const VISIT_START = 1_700_000_000_000
const emptyVisit = { undoStack: [], redoStack: [], redoGroupSizes: [], visitStart: VISIT_START }

describe('useUndoStore', () => {
  beforeEach(() => {
    useUndoStore.setState({ pages: new Map(['page1', 'page2'].map((id) => [id, emptyVisit])) })
    vi.clearAllMocks()
  })

  // ---------------------------------------------------------------------------
  // initial state
  // ---------------------------------------------------------------------------
  describe('initial state', () => {
    it('canRedo returns false for an unknown page', () => {
      expect(useUndoStore.getState().canRedo('page1')).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------
  // undo — single IPC per Ctrl+Z
  // ---------------------------------------------------------------------------
  describe('undo', () => {
    it('issues ONE undoPageGroup IPC, down to the start of the visit', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5, newSeq: 6 })]))

      const returned = await useUndoStore.getState().undo('page1')

      expect(mockedUndoPageGroup).toHaveBeenCalledTimes(1)
      expect(mockedUndoPageGroup).toHaveBeenCalledWith('page1', VISIT_START, UNDO_GROUP_WINDOW_MS)
      // Returns the newest reverted op (group[0]).
      expect(returned).toMatchObject(makeUndoResult({ seq: 5, newSeq: 6 }))
    })

    it('single-op group: pushes one redo entry, records size 1', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]))

      await useUndoStore.getState().undo('page1')

      const pageState = useUndoStore.getState().pages.get('page1')
      // The stack carries the undo's `new_op_ref` (the appended reverse op,
      // seq 6) — the ref `redo_page_op` accepts — NOT the forward op (seq 5),
      // which the backend's provenance check rejects.
      expect(pageState?.redoStack).toEqual([{ device_id: 'dev1', seq: 6 }])
      expect(pageState?.redoGroupSizes).toEqual([1])
    })

    it('multi-op group: ONE IPC reverts the whole group and applies the response', async () => {
      // Newest-first group of 3 (seqs 3,2,1): two saves of one block, and one of another.
      const group = makeGroup(3, 3, 'dev1').map((op, i) =>
        Object.assign(op, { block_id: i < 2 ? 'A' : 'B' }),
      )
      mockedUndoPageGroup.mockResolvedValueOnce(ok(group))

      const returned = await useUndoStore.getState().undo('page1')

      // Exactly one IPC for the whole group.
      expect(mockedUndoPageGroup).toHaveBeenCalledTimes(1)
      // undo() returns the newest reverted op.
      expect(returned).toMatchObject(group[0] as object)
      expect(returned).toMatchObject({
        changeType: 'edit_block',
        blockIds: ['A', 'B'],
        changeCount: 2,
      })

      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toHaveLength(3)
      // Response order is newest-first; each `new_op_ref` (the appended
      // reverse op — the ref redo must reverse) is prepended, so the
      // OLDEST original op's reverse (newSeq 1002) ends up at the FRONT — the
      // order redo pops for a correct oldest-first replay.
      expect(pageState?.redoStack).toEqual([
        { device_id: 'dev1', seq: 1002 },
        { device_id: 'dev1', seq: 1001 },
        { device_id: 'dev1', seq: 1000 },
      ])
      expect(pageState?.redoGroupSizes).toEqual([3])
    })

    it('asks for the same on a second Ctrl+Z: the backend passes over what is undone', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 4 })]))
      await useUndoStore.getState().undo('page1')

      expect(mockedUndoPageGroup).toHaveBeenLastCalledWith(
        'page1',
        VISIT_START,
        UNDO_GROUP_WINDOW_MS,
      )
    })

    it('says nothing is left when the visit has no op standing, and leaves no redo', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([]))

      const returned = await useUndoStore.getState().undo('page1')

      expect(returned).toBe(NOTHING_LEFT)
      expect(useUndoStore.getState().canRedo('page1')).toBe(false)
      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toEqual([])
      expect(pageState?.redoGroupSizes).toEqual([])
    })

    it('returns null on backend error, logs it, and warns the user', async () => {
      const err = new Error('undo failed')
      mockedUndoPageGroup.mockRejectedValueOnce(err)

      const returned = await useUndoStore.getState().undo('page1')

      expect(returned).toBeNull()
      expect(mockedLogger.error).toHaveBeenCalledWith(
        'UndoStore',
        'undo_page_group failed',
        { pageId: 'page1' },
        err,
      )
      expect(mockedToastWarning).toHaveBeenCalledTimes(1)
      // No state mutation beyond the pristine optimistic marker.
      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toEqual([])
    })

    it('does not corrupt prior state on a later backend error', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      mockedUndoPageGroup.mockRejectedValueOnce(new Error('fail'))
      await useUndoStore.getState().undo('page1')

      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toHaveLength(1)
    })

    it('runs a concurrent undo on the same page after the first (#7023)', async () => {
      mockedUndoPageGroup
        .mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 6 })]))
        .mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 4, newSeq: 7 })]))

      const [r1, r2] = await Promise.all([
        useUndoStore.getState().undo('page1'),
        useUndoStore.getState().undo('page1'),
      ])

      expect(r1).toMatchObject({ reversed_op: { device_id: 'dev1', seq: 5 } })
      expect(r2).toMatchObject({ reversed_op: { device_id: 'dev1', seq: 4 } })
      expect(mockedUndoPageGroup.mock.calls).toEqual([
        ['page1', VISIT_START, UNDO_GROUP_WINDOW_MS],
        ['page1', VISIT_START, UNDO_GROUP_WINDOW_MS],
      ])
    })

    it('a second undo after the first settles works', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 4 })]))
      await useUndoStore.getState().undo('page1')
      expect(mockedUndoPageGroup).toHaveBeenCalledTimes(2)
    })

    it('keeps a group larger than MAX_REDO_STACK whole, so one redo replays all of it', async () => {
      const size = MAX_REDO_STACK + 10
      mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(1000, size, 'dev1')))
      await useUndoStore.getState().undo('page1')

      mockedRedoPageOp.mockResolvedValue(ok(makeUndoResult({ isRedo: true })))
      await useUndoStore.getState().redo('page1')

      expect(mockedRedoPageOp).toHaveBeenCalledTimes(size)
      expect(useUndoStore.getState().canRedo('page1')).toBe(false)
    })

    it('past MAX_REDO_STACK groups, drops the oldest one whole', async () => {
      for (let i = 0; i <= MAX_REDO_STACK; i++) {
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([
            makeUndoResult({ deviceId: 'dev1', newSeq: 2 * i }),
            makeUndoResult({ deviceId: 'dev1', newSeq: 2 * i + 1 }),
          ]),
        )
        await useUndoStore.getState().undo('page1')
      }

      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoGroupSizes).toEqual(Array.from({ length: MAX_REDO_STACK }, () => 2))
      expect(pageState?.redoStack).toHaveLength(2 * MAX_REDO_STACK)
      // The first undo's two refs, 0 and 1, are the ones gone.
      expect(pageState?.redoStack.at(-1)).toEqual({ device_id: 'dev1', seq: 2 })
    })
  })

  // ---------------------------------------------------------------------------
  // redo
  // ---------------------------------------------------------------------------
  describe('redo', () => {
    it('returns null immediately when redoStack is empty (no backend call)', async () => {
      const returned = await useUndoStore.getState().redo('page1')

      expect(returned).toBeNull()
      expect(mockedRedoPageOp).not.toHaveBeenCalled()
    })

    it('pops from redoStack and calls redoPageOp', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      const redoResult = makeUndoResult({ deviceId: 'dev1', seq: 5, isRedo: true })
      mockedRedoPageOp.mockResolvedValueOnce(ok(redoResult))

      const returned = await useUndoStore.getState().redo('page1')

      // Redo targets the undo's `new_op_ref` (the reverse op, seq 6) — not the
      // original forward op (seq 5), which `redo_page_op` rejects.
      expect(mockedRedoPageOp).toHaveBeenCalledWith('dev1', 6)
      expect(returned).toMatchObject(redoResult)
    })

    it('takes one group off the redo stack after successful redo', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 4 })]))
      await useUndoStore.getState().undo('page1')

      mockedRedoPageOp.mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true })))
      await useUndoStore.getState().redo('page1')

      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toHaveLength(1)
    })

    it('returns null on backend error without changing state', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      mockedRedoPageOp.mockRejectedValueOnce(new Error('redo failed'))
      const returned = await useUndoStore.getState().redo('page1')

      expect(returned).toBeNull()
      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toHaveLength(1)
    })

    it('logs error via logger.error when redo fails', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      const err = new Error('redo failed')
      mockedRedoPageOp.mockRejectedValueOnce(err)
      await useUndoStore.getState().redo('page1')

      expect(mockedLogger.error).toHaveBeenCalledWith(
        'UndoStore',
        'redo operation failed',
        { pageId: 'page1' },
        err,
      )
    })

    it('a concurrent redo runs after the first and replays the next group (#7023)', async () => {
      mockedUndoPageGroup
        .mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 6 })]))
        .mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 4, newSeq: 7 })]))
      await useUndoStore.getState().undo('page1')
      await useUndoStore.getState().undo('page1')
      mockedRedoPageOp
        .mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 7, isRedo: true })))
        .mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 6, isRedo: true })))

      const [r1, r2] = await Promise.all([
        useUndoStore.getState().redo('page1'),
        useUndoStore.getState().redo('page1'),
      ])

      expect(r1?.reversed_op).toEqual({ device_id: 'dev1', seq: 7 })
      expect(r2?.reversed_op).toEqual({ device_id: 'dev1', seq: 6 })
      expect(mockedRedoPageOp.mock.calls).toEqual([
        ['dev1', 7],
        ['dev1', 6],
      ])
      expect(useUndoStore.getState().pages.get('page1')?.redoStack).toEqual([])
    })

    it('replays the whole group size recorded by a batch undo', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(3, 3, 'dev1')))
      await useUndoStore.getState().undo('page1')
      expect(useUndoStore.getState().pages.get('page1')?.redoGroupSizes).toEqual([3])

      mockedRedoPageOp
        .mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true, seq: 1 })))
        .mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true, seq: 2 })))
        .mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true, seq: 3 })))

      const result = await useUndoStore.getState().redo('page1')

      expect(result).not.toBeNull()
      expect(mockedRedoPageOp).toHaveBeenCalledTimes(3)
      // Redo replays oldest-first, popping each undo's `new_op_ref` (the
      // reverse ops): the oldest original op's reverse was appended LAST
      // (newSeq 1002), so it pops first, then 1001, then 1000.
      expect(mockedRedoPageOp).toHaveBeenNthCalledWith(1, 'dev1', 1002)
      expect(mockedRedoPageOp).toHaveBeenNthCalledWith(3, 'dev1', 1000)

      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toHaveLength(0)
      expect(pageState?.redoGroupSizes).toEqual([])
    })

    it('partial redo keeps a residual group-size entry for the ops still pending (#2276)', async () => {
      // Batch-undo a group of 3 → redoStack length 3, redoGroupSizes [3].
      mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(3, 3, 'dev1')))
      await useUndoStore.getState().undo('page1')
      expect(useUndoStore.getState().pages.get('page1')?.redoStack).toHaveLength(3)
      expect(useUndoStore.getState().pages.get('page1')?.redoGroupSizes).toEqual([3])

      // First op redoes; the second fails mid-group so the loop breaks. The
      // failed op is rolled back onto the stack, so 2 group ops remain pending.
      mockedRedoPageOp
        .mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true })))
        .mockRejectedValueOnce(new Error('redo failed'))

      await useUndoStore.getState().redo('page1')

      expect(mockedRedoPageOp).toHaveBeenCalledTimes(2)
      const pageState = useUndoStore.getState().pages.get('page1')
      // Only the one successful op left the stack; the other two remain.
      expect(pageState?.redoStack).toHaveLength(2)
      // The group-size entry is trimmed to the residual (2), NOT dropped whole
      // — so the invariant sum(redoGroupSizes) <= redoStack.length holds and a
      // later redo replays exactly the ops still pending.
      expect(pageState?.redoGroupSizes).toEqual([2])
      const summed = (pageState?.redoGroupSizes ?? []).reduce((s, n) => s + n, 0)
      expect(summed).toBeLessThanOrEqual(pageState?.redoStack.length ?? 0)
    })

    it('a redo whose stack was reset meanwhile leaves no size behind for the ops it lost', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(2, 2, 'dev1')))
      await useUndoStore.getState().undo('page1')
      mockedRedoPageOp.mockImplementationOnce(async () => {
        useUndoStore.getState().reanchorAfterRemoteOps('page1')
        return ok(makeUndoResult({ isRedo: true }))
      })

      await useUndoStore.getState().redo('page1')

      expect(mockedRedoPageOp).toHaveBeenCalledOnce()
      expect(useUndoStore.getState().pages.get('page1')).toMatchObject({
        redoStack: [],
        redoGroupSizes: [],
      })
    })

    // Redo carried the SAME wedge #3353 fixed on the undo path.
    // `redo_page_op` rejects non-retryably when the op_log row is gone
    // (`not_found`), when the target is not an undo op / is a replicated
    // audit row (`validation`), or when the undo op has no
    // computable reverse (`non_reversible`). Rolling such a ref back onto
    // `redoStack` made every subsequent Ctrl+Shift+Z reissue the same doomed
    // IPC. These tests assert the property "wedged" names: after the failed
    // redo, a SECOND redo must actually succeed — plus exact stack contents
    // and group-size accounting, so an orphaned ref or a residual entry with
    // no refs behind it would fail too.
    describe('non-retryable redo failures drop the dead ref (#3546)', () => {
      it('validation: drops the ref, trims its group size, AND a later redo works', async () => {
        // Two single undos → redoStack [101, 100], redoGroupSizes [1, 1].
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 100 })]),
        )
        await useUndoStore.getState().undo('page1')
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 4, newSeq: 101 })]),
        )
        await useUndoStore.getState().undo('page1')
        expect(useUndoStore.getState().pages.get('page1')?.redoGroupSizes).toEqual([1, 1])

        mockedRedoPageOp.mockRejectedValueOnce({
          kind: 'validation',
          message: 'redo target (dev1, 101) is a replicated audit op (#2549)',
        })

        const first = await useUndoStore.getState().redo('page1')
        expect(first).toBeNull()

        const afterFirst = useUndoStore.getState().pages.get('page1')
        // The dead ref is gone, the surviving one untouched, and its group
        // entry went with it — not left behind pointing at nothing.
        expect(afterFirst?.redoStack).toEqual([{ device_id: 'dev1', seq: 100 }])
        expect(afterFirst?.redoGroupSizes).toEqual([1])
        // Nothing was replayed → no `{ refs: [] }` entry pushed onto undo.
        expect(afterFirst?.undoStack).toEqual([])

        // The property a "wedge" violates: Ctrl+Shift+Z again must actually
        // succeed against the ref underneath, not reissue the dead one.
        mockedRedoPageOp.mockResolvedValueOnce(
          ok(makeUndoResult({ deviceId: 'dev1', seq: 100, newSeq: 300, isRedo: true })),
        )
        const second = await useUndoStore.getState().redo('page1')

        expect(mockedRedoPageOp).toHaveBeenLastCalledWith('dev1', 100)
        expect(second).not.toBeNull()
        const afterSecond = useUndoStore.getState().pages.get('page1')
        expect(afterSecond?.redoStack).toEqual([])
        expect(afterSecond?.redoGroupSizes).toEqual([])
        expect(afterSecond?.undoStack[0]?.refs).toEqual([{ device_id: 'dev1', seq: 300 }])
      })

      it('not_found and non_reversible drop the ref too', async () => {
        for (const err of [
          { kind: 'not_found', message: 'op_log (dev1, 100) not found' },
          { kind: 'non_reversible', message: 'Non-reversible operation: move_block' },
        ]) {
          useUndoStore.getState().reanchorAfterRemoteOps('page1')
          mockedUndoPageGroup.mockResolvedValueOnce(
            ok([makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 100 })]),
          )
          await useUndoStore.getState().undo('page1')

          mockedRedoPageOp.mockRejectedValueOnce(err)
          await useUndoStore.getState().redo('page1')

          const after = useUndoStore.getState().pages.get('page1')
          expect(after?.redoStack, `kind=${err.kind}`).toEqual([])
          expect(after?.redoGroupSizes, `kind=${err.kind}`).toEqual([])
          expect(useUndoStore.getState().canRedo('page1'), `kind=${err.kind}`).toBe(false)
        }
      })

      it('a TRANSIENT failure still retains the ref for retry', async () => {
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 100 })]),
        )
        await useUndoStore.getState().undo('page1')

        mockedRedoPageOp.mockRejectedValueOnce({
          kind: 'pool_busy',
          message: 'pool exhausted',
        })
        await useUndoStore.getState().redo('page1')

        // Untouched — the next Ctrl+Shift+Z must be able to retry it.
        const after = useUndoStore.getState().pages.get('page1')
        expect(after?.redoStack).toEqual([{ device_id: 'dev1', seq: 100 }])
        expect(after?.redoGroupSizes).toEqual([1])
      })

      it('mid-group drop shrinks the residual by the dropped ref, not just the redone ones', async () => {
        // Batch-undo a group of 3 → redoStack length 3, redoGroupSizes [3].
        mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(3, 3, 'dev1')))
        await useUndoStore.getState().undo('page1')
        expect(useUndoStore.getState().pages.get('page1')?.redoStack).toHaveLength(3)

        // One redoes; the second is rejected non-retryably and DROPPED, so
        // only ONE group ref is still pending — the residual must be 1, not
        // the 2 a `groupSize - redoneCount` arithmetic would produce.
        mockedRedoPageOp
          .mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true })))
          .mockRejectedValueOnce({
            kind: 'non_reversible',
            message: 'reinserted parent no longer exists',
          })

        await useUndoStore.getState().redo('page1')

        const after = useUndoStore.getState().pages.get('page1')
        expect(after?.redoStack).toHaveLength(1)
        expect(after?.redoGroupSizes).toEqual([1])
        // The pairing the undo path relies on — a residual of 2 here would
        // promise a later redo two refs that no longer exist.
        const summed = (after?.redoGroupSizes ?? []).reduce((s, n) => s + n, 0)
        expect(summed).toBeLessThanOrEqual(after?.redoStack.length ?? 0)
      })
    })

    it('handles mixed group sizes correctly', async () => {
      // First batch undo of 2, then a single undo.
      mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(4, 2, 'dev1')))
      await useUndoStore.getState().undo('page1')
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 2 })]))
      await useUndoStore.getState().undo('page1')

      expect(useUndoStore.getState().pages.get('page1')?.redoGroupSizes).toEqual([2, 1])

      // First redo replays the most-recent group (size 1).
      mockedRedoPageOp.mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true, seq: 2 })))
      await useUndoStore.getState().redo('page1')
      expect(mockedRedoPageOp).toHaveBeenCalledTimes(1)
      expect(useUndoStore.getState().pages.get('page1')?.redoGroupSizes).toEqual([2])

      // Second redo replays the earlier group (size 2).
      mockedRedoPageOp
        .mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true, seq: 3 })))
        .mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true, seq: 4 })))
      await useUndoStore.getState().redo('page1')
      expect(mockedRedoPageOp).toHaveBeenCalledTimes(3)
      expect(useUndoStore.getState().pages.get('page1')?.redoGroupSizes).toEqual([])
    })
  })

  // ---------------------------------------------------------------------------
  // A press while an undo or redo is in flight runs after it settles
  // ---------------------------------------------------------------------------
  describe('presses queued behind an in-flight undo or redo (#7023)', () => {
    const ref = (seq: number) => ({ device_id: 'dev1', seq })
    /** The backend's answer to undoing `seq`: its reverse op is `seq + 100`. */
    const undone = (seq: number) => ok(makeUndoResult({ deviceId: 'dev1', seq, newSeq: seq + 100 }))

    /** One undo entry per seq, oldest first, each its own step. */
    function recordSteps(...seqs: number[]) {
      for (const seq of seqs) {
        useUndoStore.getState().onNewAction('page1', [ref(seq)], undefined, { merge: false })
      }
    }

    it('three undo() calls without awaiting undo three steps, newest first', async () => {
      recordSteps(1, 2, 3)
      mockedUndoOp
        .mockResolvedValueOnce(undone(3))
        .mockResolvedValueOnce(undone(2))
        .mockResolvedValueOnce(undone(1))

      const results = await Promise.all([
        useUndoStore.getState().undo('page1'),
        useUndoStore.getState().undo('page1'),
        useUndoStore.getState().undo('page1'),
      ])

      expect(mockedUndoOp.mock.calls).toEqual([[ref(3)], [ref(2)], [ref(1)]])
      expect(results).toMatchObject([3, 2, 1].map((seq) => ({ reversed_op: ref(seq) })))
      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.undoStack).toEqual([])
      expect(pageState?.redoStack).toEqual([ref(101), ref(102), ref(103)])
    })

    it('interleaved undo, redo, undo run in press order', async () => {
      recordSteps(1, 2)
      mockedUndoOp.mockResolvedValueOnce(undone(2)).mockResolvedValueOnce(undone(202))
      mockedRedoPageOp.mockResolvedValueOnce(
        ok(makeUndoResult({ deviceId: 'dev1', seq: 102, newSeq: 202, isRedo: true })),
      )

      const [undo1, redo, undo2] = await Promise.all([
        useUndoStore.getState().undo('page1'),
        useUndoStore.getState().redo('page1'),
        useUndoStore.getState().undo('page1'),
      ])

      // The redo replays the first undo's reverse op; the second undo takes back that redo.
      expect(mockedUndoOp.mock.calls).toEqual([[ref(2)], [ref(202)]])
      expect(mockedRedoPageOp.mock.calls).toEqual([['dev1', 102]])
      expect([undo1, redo, undo2]).toMatchObject([
        { reversed_op: ref(2) },
        { reversed_op: ref(102) },
        { reversed_op: ref(202) },
      ])
      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.undoStack.map((entry) => entry.refs)).toEqual([[ref(1)]])
      expect(pageState?.redoStack).toEqual([ref(302)])
    })

    it('a refusal mid-queue does not block the next press', async () => {
      recordSteps(1, 2, 3)
      mockedUndoOp
        .mockResolvedValueOnce(undone(3))
        .mockRejectedValueOnce({ kind: 'validation', message: 'op (dev1, 2) is already reversed' })
        .mockResolvedValueOnce(undone(1))

      const results = await Promise.all([
        useUndoStore.getState().undo('page1'),
        useUndoStore.getState().undo('page1'),
        useUndoStore.getState().undo('page1'),
      ])

      // The refused entry is dropped as permanent; the third press undoes the one below it.
      expect(mockedUndoOp.mock.calls).toEqual([[ref(3)], [ref(2)], [ref(1)]])
      expect(results).toMatchObject([{ reversed_op: ref(3) }, null, { reversed_op: ref(1) }])
      expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
    })

    it('a press still queued when its page is cleared is dropped, not run on the cleared page', async () => {
      recordSteps(1, 2)
      let answerFirst: () => void = () => {}
      mockedUndoOp.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerFirst = () => resolve(undone(2))
          }),
      )

      const first = useUndoStore.getState().undo('page1')
      const queued = useUndoStore.getState().undo('page1')
      useUndoStore.getState().clearPage('page1')
      answerFirst()

      expect(await queued).toBeNull()
      await first
      // On the cleared page it would fall to the positional undo.
      expect(mockedUndoOp.mock.calls).toEqual([[ref(2)]])
      expect(mockedUndoPageGroup).not.toHaveBeenCalled()
    })

    it('a press made after leaving and coming back runs behind the one from before the leave', async () => {
      recordSteps(1, 2)
      let answerFirst: () => void = () => {}
      mockedUndoOp
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answerFirst = () => resolve(undone(2))
            }),
        )
        .mockResolvedValueOnce(undone(3))

      const first = useUndoStore.getState().undo('page1')
      useUndoStore.getState().clearPage('page1')
      recordSteps(3)
      const afterReturn = useUndoStore.getState().undo('page1')
      answerFirst()

      await first
      expect(await afterReturn).toMatchObject({ reversed_op: ref(3) })
      expect(mockedUndoOp.mock.calls).toEqual([[ref(2)], [ref(3)]])
    })

    it('a press that throws does not block the one queued behind it', async () => {
      recordSteps(1, 2)
      mockedUndoOp.mockResolvedValueOnce(undone(2)).mockResolvedValueOnce(undone(1))
      // The first press's first state change throws, once its IPC answered.
      let thrown = false
      const unsubscribe = useUndoStore.subscribe(() => {
        if (thrown) return
        thrown = true
        throw new Error('subscriber failed')
      })

      try {
        const first = useUndoStore.getState().undo('page1')
        const second = useUndoStore.getState().undo('page1')
        await expect(first).rejects.toThrow('subscriber failed')
        await expect(second).resolves.toMatchObject({ reversed_op: ref(1) })
      } finally {
        unsubscribe()
      }
      expect(mockedUndoOp.mock.calls).toEqual([[ref(2)], [ref(1)]])
    })

    it('latestUndoEntry is undefined while an undo reverts the top entry, then the one below', async () => {
      recordSteps(1, 2)
      const [top, below] = useUndoStore.getState().pages.get('page1')?.undoStack ?? []
      let answer: () => void = () => {}
      mockedUndoOp.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () => resolve(undone(2))
          }),
      )
      expect(latestUndoEntry('page1')).toBe(top)

      const undo = useUndoStore.getState().undo('page1')
      // A toast's Undo on `top` sees it as stale, rather than queueing to take `below`.
      expect(latestUndoEntry('page1')).toBeUndefined()
      answer()
      await undo

      expect(latestUndoEntry('page1')).toBe(below)
    })
  })

  // ---------------------------------------------------------------------------
  // canRedo
  // ---------------------------------------------------------------------------
  describe('canRedo', () => {
    it('returns true after undo', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      expect(useUndoStore.getState().canRedo('page1')).toBe(true)
    })

    it('returns false after undo then redo (stack empty)', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      mockedRedoPageOp.mockResolvedValueOnce(ok(makeUndoResult({ isRedo: true })))
      await useUndoStore.getState().redo('page1')

      expect(useUndoStore.getState().canRedo('page1')).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------
  // onNewAction
  // ---------------------------------------------------------------------------
  describe('onNewAction', () => {
    it('clears redoStack', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      expect(useUndoStore.getState().pages.get('page1')?.redoStack).toHaveLength(1)

      useUndoStore.getState().onNewAction('page1')

      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toEqual([])
    })

    it('is safe to call on a page with no prior state', () => {
      useUndoStore.getState().onNewAction('new-page')

      const pageState = useUndoStore.getState().pages.get('new-page')
      expect(pageState?.redoStack).toEqual([])
    })
  })

  // ---------------------------------------------------------------------------
  // The visit: undo takes back nothing older than its start (#7599)
  // ---------------------------------------------------------------------------
  describe('a visit (#7599)', () => {
    const NOW = VISIT_START + 60_000
    const visitStart = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.visitStart

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    /** An undo held open, and what answers it. */
    function holdUndoOpen() {
      let answer: (r: ReturnType<typeof makeUndoResult>[]) => void = () => {}
      mockedUndoPageGroup.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = (r) => resolve(ok(r))
          }),
      )
      const undone = useUndoStore.getState().undo('page1')
      return { undone, answer: () => answer([makeUndoResult({ seq: 5 })]) }
    }

    it('begins with an empty history, whatever was recorded before the page opened', async () => {
      useUndoStore.getState().endVisit('page1')
      useUndoStore.getState().onNewAction('page1', [{ device_id: 'dev1', seq: 3 }])

      useUndoStore.getState().beginVisit('page1')

      mockedUndoPageGroup.mockResolvedValueOnce(ok([]))
      expect(await useUndoStore.getState().undo('page1')).toBe(NOTHING_LEFT)
      expect(mockedUndoOp).not.toHaveBeenCalled()
      expect(mockedUndoPageGroup).toHaveBeenCalledWith('page1', NOW, UNDO_GROUP_WINDOW_MS)
    })

    it('goes on when the page opens after a step was already recorded in it', async () => {
      useUndoStore.getState().endVisit('page1')
      useUndoStore.getState().beginVisit('page1')
      useUndoStore.getState().onNewAction('page1', [{ device_id: 'dev1', seq: 5 }])
      vi.setSystemTime(NOW + 1000)
      useUndoStore.getState().beginVisit('page1')

      expect(visitStart('page1')).toBe(NOW)
      expect(useUndoStore.getState().pages.get('page1')?.undoStack[0]?.refs).toEqual([
        { device_id: 'dev1', seq: 5 },
      ])
    })

    it('takes back an op of no recorded action, such as an agent’s while the page is open', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))

      expect(await useUndoStore.getState().undo('page1')).toMatchObject(makeUndoResult({ seq: 5 }))
    })

    it('goes on past the entries the stack holds, down to its start', async () => {
      for (let seq = 0; seq <= MAX_UNDO_STACK; seq++) {
        useUndoStore
          .getState()
          .onNewAction('page1', [{ device_id: 'dev1', seq }], undefined, { merge: false })
      }
      mockedUndoOp.mockImplementation(async (ref: OpRef) => ok(makeUndoResult({ seq: ref.seq })))
      for (let i = 0; i < MAX_UNDO_STACK; i++) await useUndoStore.getState().undo('page1')

      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 0 })]))
      expect(await useUndoStore.getState().undo('page1')).toMatchObject(makeUndoResult({ seq: 0 }))
      expect(mockedUndoPageGroup).toHaveBeenCalledWith('page1', VISIT_START, UNDO_GROUP_WINDOW_MS)
    })

    it('undoes nothing by age on a page that is not open', async () => {
      useUndoStore.getState().onNewAction('closed')

      expect(await useUndoStore.getState().undo('closed')).toBe(NOTHING_LEFT)
      expect(await useUndoStore.getState().undo('never-seen')).toBe(NOTHING_LEFT)
      expect(mockedUndoPageGroup).not.toHaveBeenCalled()
    })

    it('keeps its start through a new action', () => {
      useUndoStore.getState().onNewAction('page1')
      expect(visitStart('page1')).toBe(VISIT_START)
    })

    it('keeps its start when another writer’s ops reset the stacks', () => {
      useUndoStore.getState().onNewAction('page1')
      useUndoStore.getState().reanchorAfterRemoteOps('page1')
      expect(useUndoStore.getState().pages.get('page1')).toEqual(emptyVisit)
    })

    it('starts anew when the page is left while it stays open elsewhere', () => {
      useUndoStore.getState().onNewAction('page1')
      useUndoStore.getState().clearPage('page1')
      expect(useUndoStore.getState().pages.get('page1')).toEqual({ ...emptyVisit, visitStart: NOW })
    })

    it('leaves nothing behind for a page that is open nowhere', () => {
      useUndoStore.getState().onNewAction('closed')
      useUndoStore.getState().clearPage('closed')
      useUndoStore.getState().clearPage('never-seen')
      expect([...useUndoStore.getState().pages.keys()]).toEqual(['page1', 'page2'])
    })

    it('ends with the page’s last store', () => {
      useUndoStore.getState().endVisit('page1')
      expect([...useUndoStore.getState().pages.keys()]).toEqual(['page2'])
    })

    // Its result belongs to the visit that is over: nothing of it to redo here.
    it.each(['clearPage', 'endVisit'] as const)(
      'an undo answered after %s leaves no redo',
      async (leave) => {
        const { undone, answer } = holdUndoOpen()
        useUndoStore.getState()[leave]('page1')
        answer()
        await undone

        expect(useUndoStore.getState().canRedo('page1')).toBe(false)
        expect(useUndoStore.getState().pages.has('page1')).toBe(leave === 'clearPage')
      },
    )

    it('a redo answered after the page is left returns nothing to the undo stack', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 5 })]))
      await useUndoStore.getState().undo('page1')
      let answer: () => void = () => {}
      mockedRedoPageOp.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () => resolve(ok(makeUndoResult({ isRedo: true })))
          }),
      )
      const redone = useUndoStore.getState().redo('page1')
      useUndoStore.getState().clearPage('page1')
      answer()
      await redone

      expect(useUndoStore.getState().pages.get('page1')).toEqual({ ...emptyVisit, visitStart: NOW })
    })

    it.each(['clearPage', 'endVisit'] as const)(
      'a press still queued when %s runs is dropped',
      async (leave) => {
        const { undone, answer } = holdUndoOpen()
        const queued = useUndoStore.getState().undo('page1')
        useUndoStore.getState()[leave]('page1')
        answer()
        await undone

        expect(await queued).toBeNull()
        expect(mockedUndoPageGroup).toHaveBeenCalledTimes(1)
      },
    )
  })

  // ---------------------------------------------------------------------------
  // reanchorAfterRemoteOps (undo × sync coherence)
  // ---------------------------------------------------------------------------
  describe('reanchorAfterRemoteOps (#731)', () => {
    it('clears redoStack after remote ops land', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]))
      await useUndoStore.getState().undo('page1')
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 4 })]))
      await useUndoStore.getState().undo('page1')

      const before = useUndoStore.getState().pages.get('page1')
      expect(before?.redoStack).toHaveLength(2)

      useUndoStore.getState().reanchorAfterRemoteOps('page1')

      const after = useUndoStore.getState().pages.get('page1')
      expect(after?.redoStack).toEqual([])
      expect(after?.redoGroupSizes).toEqual([])
    })

    it('the next undo after re-anchor takes the newest group', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]))
      await useUndoStore.getState().undo('page1')

      useUndoStore.getState().reanchorAfterRemoteOps('page1')

      mockedUndoPageGroup.mockClear()
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev2', seq: 99 })]))
      await useUndoStore.getState().undo('page1')

      expect(mockedUndoPageGroup).toHaveBeenCalledWith('page1', VISIT_START, UNDO_GROUP_WINDOW_MS)
    })

    it('is a no-op for a page with no prior undo state', () => {
      useUndoStore.getState().reanchorAfterRemoteOps('untouched-page')
      expect(useUndoStore.getState().pages.has('untouched-page')).toBe(false)
    })

    it('only re-anchors the named page, leaving others intact', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]))
      await useUndoStore.getState().undo('page1')
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev2', seq: 8 })]))
      await useUndoStore.getState().undo('page2')

      useUndoStore.getState().reanchorAfterRemoteOps('page1')

      expect(useUndoStore.getState().pages.get('page1')?.redoStack).toEqual([])
      expect(useUndoStore.getState().pages.get('page2')?.redoStack).toHaveLength(1)
    })

    // -------------------------------------------------------------------------
    // Reanchor / onNewAction interleaving with an IN-FLIGHT
    // undo. Under the single-IPC design the whole group is applied in ONE `set`
    // after the await, so there is no per-op window in which a reanchor can
    // strand an orphan `redoGroupSizes` entry. These tests pin the post-resolve
    // state across the seam: reanchor resets the live entry, then the batch
    // response is applied cleanly onto the reanchored baseline.
    // -------------------------------------------------------------------------
    describe('#1692 — interleaving with an in-flight undo', () => {
      it('reanchor fired mid-undo: the batch result still applies onto the reanchored entry', async () => {
        let resolveUndo: (r: ReturnType<typeof makeUndoResult>[]) => void = () => {}
        mockedUndoPageGroup.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveUndo = (r) => resolve(ok(r))
            }),
        )

        const undoPromise = useUndoStore.getState().undo('page1')
        await Promise.resolve()
        // A sync lands remote ops mid-undo → re-anchor resets the live entry.
        useUndoStore.getState().reanchorAfterRemoteOps('page1')
        const midFlight = useUndoStore.getState().pages.get('page1')
        expect(midFlight?.redoStack).toEqual([])
        expect(midFlight?.redoGroupSizes).toEqual([])

        // Backend resolves with a single-op group; applied onto the reanchored
        // baseline.
        resolveUndo([makeUndoResult({ deviceId: 'dev1', seq: 5 })])
        await undoPromise

        const after = useUndoStore.getState().pages.get('page1')
        expect(after?.redoStack).toHaveLength(1)
        expect(after?.redoGroupSizes).toEqual([1])
      })

      it('onNewAction fired mid-undo behaves like reanchor across the seam', async () => {
        let resolveUndo: (r: ReturnType<typeof makeUndoResult>[]) => void = () => {}
        mockedUndoPageGroup.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveUndo = (r) => resolve(ok(r))
            }),
        )

        const undoPromise = useUndoStore.getState().undo('page1')
        await Promise.resolve()

        useUndoStore.getState().onNewAction('page1')
        expect(useUndoStore.getState().pages.get('page1')?.redoStack).toEqual([])

        resolveUndo([makeUndoResult({ deviceId: 'dev1', seq: 5 })])
        await undoPromise

        const after = useUndoStore.getState().pages.get('page1')
        expect(after?.redoStack).toHaveLength(1)
        expect(after?.redoGroupSizes).toEqual([1])
      })

      it('reanchor mid batch-undo keeps the redoGroupSizes invariant (#1561)', async () => {
        // A 3-op group held open; reanchor wipes the live entry before it
        // resolves. The single post-await set then applies all 3 cleanly onto
        // the pristine baseline — no orphan size entry, invariant preserved.
        let resolveUndo: (r: ReturnType<typeof makeUndoResult>[]) => void = () => {}
        mockedUndoPageGroup.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveUndo = (r) => resolve(ok(r))
            }),
        )

        const undoPromise = useUndoStore.getState().undo('page1')
        await Promise.resolve()

        useUndoStore.getState().reanchorAfterRemoteOps('page1')
        expect(useUndoStore.getState().pages.get('page1')?.redoStack).toEqual([])

        resolveUndo(makeGroup(3, 3, 'dev1'))
        await undoPromise

        const after = useUndoStore.getState().pages.get('page1')
        expect(after?.redoStack).toHaveLength(3)
        const summed = (after?.redoGroupSizes ?? []).reduce((s, n) => s + n, 0)
        expect(summed).toBeLessThanOrEqual(after?.redoStack.length ?? 0)
        expect(after?.redoGroupSizes).toEqual([3])

        // Redo replays exactly the recorded group with no stranded entry.
        mockedRedoPageOp.mockResolvedValue(ok(makeUndoResult({ isRedo: true })))
        const redone = await useUndoStore.getState().redo('page1')
        expect(redone).not.toBeNull()
        expect(mockedRedoPageOp).toHaveBeenCalledTimes(3)

        const settled = useUndoStore.getState().pages.get('page1')
        expect(settled?.redoStack).toEqual([])
        expect(settled?.redoGroupSizes).toEqual([])
      })
    })
  })

  // ---------------------------------------------------------------------------
  // multiple pages tracked independently
  // ---------------------------------------------------------------------------
  describe('multiple pages', () => {
    it('tracks undo state for different pages independently', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 1 })]))
      await useUndoStore.getState().undo('page1')

      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev2', seq: 10 })]))
      await useUndoStore.getState().undo('page2')
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev2', seq: 9 })]))
      await useUndoStore.getState().undo('page2')

      const page1State = useUndoStore.getState().pages.get('page1')
      const page2State = useUndoStore.getState().pages.get('page2')

      expect(page1State?.redoStack).toHaveLength(1)
      expect(page2State?.redoStack).toHaveLength(2)
    })

    it('onNewAction on page1 does not affect page2', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 1 })]))
      await useUndoStore.getState().undo('page1')
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 10 })]))
      await useUndoStore.getState().undo('page2')

      useUndoStore.getState().onNewAction('page1')

      expect(useUndoStore.getState().pages.get('page1')?.redoStack).toEqual([])
      expect(useUndoStore.getState().pages.get('page2')?.redoStack).toHaveLength(1)
    })

    it('clearPage on page1 does not affect page2', async () => {
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 1 })]))
      await useUndoStore.getState().undo('page1')
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ seq: 10 })]))
      await useUndoStore.getState().undo('page2')

      useUndoStore.getState().clearPage('page1')

      expect(useUndoStore.getState().canRedo('page1')).toBe(false)
      expect(useUndoStore.getState().canRedo('page2')).toBe(true)
    })
  })

  // ---------------------------------------------------------------------------
  // Ref-addressed undo: refs captured from the mutation response at
  // `onNewAction` time are the undo targets; `undoOp` / `undoOps` submit the
  // EXACT captured refs (killing the positional race), and the
  // positional `undoPageGroup` path survives only as the documented fallback
  // for ref-less entries (batch commands) and pre-tracking history.
  // ---------------------------------------------------------------------------
  describe('#2468 — ref-addressed undo', () => {
    const ref = (seq: number, deviceId = 'dev1') => ({ device_id: deviceId, seq })

    describe('capture (onNewAction with op_refs)', () => {
      it('pushes a ref entry onto the undo stack and clears redo state', () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toHaveLength(1)
        expect(pageState?.undoStack[0]?.refs).toEqual([ref(5)])
        expect(pageState?.redoStack).toEqual([])
        expect(pageState?.redoGroupSizes).toEqual([])
      })

      it('a ref-less onNewAction pushes a positional-fallback entry (refs: null)', () => {
        useUndoStore.getState().onNewAction('page1')

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toHaveLength(1)
        expect(pageState?.undoStack[0]?.refs).toBeNull()
      })

      it('an EMPTY op_refs array (idempotent no-op) pushes nothing and preserves redo state', async () => {
        // Seed redo state via an undo first.
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 5 })]),
        )
        await useUndoStore.getState().undo('page1')
        expect(useUndoStore.getState().canRedo('page1')).toBe(true)

        // e.g. add_tag on an already-tagged block: the backend appended NO op
        // (`op_refs: []`) — nothing to undo, and the redo history of an
        // action that changed nothing must survive.
        useUndoStore.getState().onNewAction('page1', [])

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toEqual([])
        expect(pageState?.redoStack).toHaveLength(1)
        expect(pageState?.redoGroupSizes).toEqual([1])
      })
    })

    describe('#2600 — coalesceKey session grouping (block-level undo for debounced commits)', () => {
      it('same coalesceKey merges into ONE entry even long past the timed window', () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(1)], 'edit:A')
          // Ten windows later — a keyless action would start a NEW entry, but a
          // block's next debounced commit must still fold into the same undo.
          vi.setSystemTime(1_000_000 + UNDO_GROUP_WINDOW_MS * 10)
          useUndoStore.getState().onNewAction('page1', [ref(2)], 'edit:A')

          const stack = useUndoStore.getState().pages.get('page1')?.undoStack
          expect(stack).toHaveLength(1)
          expect(stack?.[0]?.refs).toEqual([ref(1), ref(2)])
          expect(stack?.[0]?.coalesceKey).toBe('edit:A')
        } finally {
          vi.useRealTimers()
        }
      })

      it('a DIFFERENT coalesceKey (another block) does NOT merge across the window gap', () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(2_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(1)], 'edit:A')
          // Past the timed window: `edit:A` would still fold in by key, but a
          // different block's commit must start its own undo entry.
          vi.setSystemTime(2_000_000 + UNDO_GROUP_WINDOW_MS + 1)
          useUndoStore.getState().onNewAction('page1', [ref(2)], 'edit:B')

          const stack = useUndoStore.getState().pages.get('page1')?.undoStack
          expect(stack).toHaveLength(2)
          expect(stack?.[0]?.refs).toEqual([ref(2)])
          expect(stack?.[1]?.refs).toEqual([ref(1)])
        } finally {
          vi.useRealTimers()
        }
      })

      it('within the timed window, coalescing stays key-agnostic (legacy #2468 burst grouping preserved)', () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(2_500_000)
          useUndoStore.getState().onNewAction('page1', [ref(1)], 'edit:A')
          // Two DIFFERENT keys inside the 500ms window still merge — the change
          // only EXTENDS grouping for same-key sessions, never narrows the
          // existing burst window.
          vi.setSystemTime(2_500_000 + 10)
          useUndoStore.getState().onNewAction('page1', [ref(2)], 'edit:B')

          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toHaveLength(1)
        } finally {
          vi.useRealTimers()
        }
      })

      it('a keyless action still coalesces ONLY within the timed window (unchanged #2468 behavior)', () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(3_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(1)])
          vi.setSystemTime(3_000_000 + UNDO_GROUP_WINDOW_MS + 1)
          useUndoStore.getState().onNewAction('page1', [ref(2)])

          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toHaveLength(2)
        } finally {
          vi.useRealTimers()
        }
      })

      it('a coalesced same-key session reverts as ONE atomic undoOps (newest-first)', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(4_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(1)], 'edit:A')
          vi.setSystemTime(4_000_000 + UNDO_GROUP_WINDOW_MS * 5)
          useUndoStore.getState().onNewAction('page1', [ref(2)], 'edit:A')
        } finally {
          vi.useRealTimers()
        }

        mockedUndoOps.mockResolvedValueOnce(
          ok([
            { ...makeUndoResult({ deviceId: 'dev1', seq: 2 }), block_id: 'page2' },
            { ...makeUndoResult({ deviceId: 'dev1', seq: 1 }), block_id: 'page1' },
            { ...makeUndoResult({ deviceId: 'dev1', seq: 1 }), block_id: 'page2' },
            { ...makeUndoResult({ deviceId: 'dev1', seq: 1 }), block_id: null },
          ]),
        )
        const step = await useUndoStore.getState().undo('page1')

        expect(mockedUndoOps).toHaveBeenCalledTimes(1)
        expect(mockedUndoOps).toHaveBeenCalledWith([ref(2), ref(1)])
        expect(mockedUndoOp).not.toHaveBeenCalled()
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
        expect(step).toMatchObject({ blockIds: ['page2', 'page1'] })
      })
    })

    describe('undo submits the CAPTURED ref (#2446 race)', () => {
      it('uses undoOp with the exact captured ref even when newer ops landed in between', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])

        // A newer op (seq 6+) lands in the backend op log WITHOUT a local
        // notification (a sync flush, another pane's debounced edit) — a
        // positional undo would now target the WRONG op. Ref
        // addressing is immune: nothing in the store shifts, and undo
        // submits exactly the ref captured at action time.
        mockedUndoOp.mockResolvedValueOnce(
          ok(makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 100 })),
        )

        const returned = await useUndoStore.getState().undo('page1')

        expect(mockedUndoOp).toHaveBeenCalledTimes(1)
        expect(mockedUndoOp).toHaveBeenCalledWith(ref(5))
        expect(mockedUndoOps).not.toHaveBeenCalled()
        expect(mockedUndoPageGroup).not.toHaveBeenCalled()
        expect(returned).toMatchObject(makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 100 }))

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toEqual([])
        // Redo carries the undo's new_op_ref (the appended reverse op).
        expect(pageState?.redoStack).toEqual([ref(100)])
        expect(pageState?.redoGroupSizes).toEqual([1])
      })

      it('separate entries keep their own captured refs (LIFO)', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(5)])
          // Past the window → a distinct entry.
          vi.setSystemTime(1_000_000 + UNDO_GROUP_WINDOW_MS + 1)
          useUndoStore.getState().onNewAction('page1', [ref(9)])
          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toHaveLength(2)

          mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 9 })))
          await useUndoStore.getState().undo('page1')
          expect(mockedUndoOp).toHaveBeenLastCalledWith(ref(9))

          mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 5 })))
          await useUndoStore.getState().undo('page1')
          expect(mockedUndoOp).toHaveBeenLastCalledWith(ref(5))

          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
        } finally {
          vi.useRealTimers()
        }
      })

      it('after the ref stack drains, undo falls back to the newest group still standing', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])
        mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 5 })))
        await useUndoStore.getState().undo('page1')

        // Stack empty → pre-tracking history → positional fallback.
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 4 })]),
        )
        await useUndoStore.getState().undo('page1')

        expect(mockedUndoPageGroup).toHaveBeenCalledTimes(1)
        expect(mockedUndoPageGroup).toHaveBeenCalledWith('page1', VISIT_START, UNDO_GROUP_WINDOW_MS)
      })
    })

    describe('capture-time coalescing (one undoOps call per group)', () => {
      it('actions within the window accumulate ONE entry; undo issues ONE atomic undoOps (newest-first)', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          // One action appending two ops (e.g. a recurrence burst)…
          useUndoStore.getState().onNewAction('page1', [ref(1), ref(2)])
          // …and a second action 300ms later — inside the window.
          vi.setSystemTime(1_000_300)
          useUndoStore.getState().onNewAction('page1', [ref(3)])

          const pageState = useUndoStore.getState().pages.get('page1')
          expect(pageState?.undoStack).toHaveLength(1)
          expect(pageState?.undoStack[0]?.refs).toEqual([ref(1), ref(2), ref(3)])

          mockedUndoOps.mockResolvedValueOnce(
            ok([
              makeUndoResult({ deviceId: 'dev1', seq: 3, newSeq: 103 }),
              makeUndoResult({ deviceId: 'dev1', seq: 2, newSeq: 102 }),
              makeUndoResult({ deviceId: 'dev1', seq: 1, newSeq: 101 }),
            ]),
          )

          const returned = await useUndoStore.getState().undo('page1')

          // ONE atomic IPC for the whole coalesced group, refs newest-first.
          expect(mockedUndoOps).toHaveBeenCalledTimes(1)
          expect(mockedUndoOps).toHaveBeenCalledWith([ref(3), ref(2), ref(1)])
          expect(mockedUndoOp).not.toHaveBeenCalled()
          expect(mockedUndoPageGroup).not.toHaveBeenCalled()
          expect(returned).toMatchObject(makeUndoResult({ deviceId: 'dev1', seq: 3, newSeq: 103 }))

          const after = useUndoStore.getState().pages.get('page1')
          expect(after?.undoStack).toEqual([])
          // Newest-first results prepended in order → OLDEST op's reverse at
          // the front, the order redo pops for oldest-first replay.
          expect(after?.redoStack).toEqual([ref(101), ref(102), ref(103)])
          expect(after?.redoGroupSizes).toEqual([3])
        } finally {
          vi.useRealTimers()
        }
      })

      it('the coalescing window SLIDES with each action', () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(1)])
          vi.setSystemTime(1_000_400)
          useUndoStore.getState().onNewAction('page1', [ref(2)])
          // 800ms after the FIRST action but only 400ms after the second —
          // still one group (mirrors the backend's consecutive-gap rule).
          vi.setSystemTime(1_000_800)
          useUndoStore.getState().onNewAction('page1', [ref(3)])

          const pageState = useUndoStore.getState().pages.get('page1')
          expect(pageState?.undoStack).toHaveLength(1)
          expect(pageState?.undoStack[0]?.refs).toEqual([ref(1), ref(2), ref(3)])
        } finally {
          vi.useRealTimers()
        }
      })

      it('a ref-less action inside the window degrades the merged entry to the positional fallback', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(5)])
          // A batch command (no refs) lands 100ms later — same burst.
          vi.setSystemTime(1_000_100)
          useUndoStore.getState().onNewAction('page1')

          const pageState = useUndoStore.getState().pages.get('page1')
          expect(pageState?.undoStack).toHaveLength(1)
          expect(pageState?.undoStack[0]?.refs).toBeNull()

          // Undo of the mixed burst goes through the positional group path,
          // which the backend coalesces over the SAME window — one Ctrl+Z
          // still reverts the whole burst.
          mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(6, 2, 'dev1')))
          await useUndoStore.getState().undo('page1')

          expect(mockedUndoPageGroup).toHaveBeenCalledWith(
            'page1',
            VISIT_START,
            UNDO_GROUP_WINDOW_MS,
          )
          expect(mockedUndoOp).not.toHaveBeenCalled()
          expect(mockedUndoOps).not.toHaveBeenCalled()
          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
        } finally {
          vi.useRealTimers()
        }
      })
    })

    describe('redo → undo target cycling', () => {
      it('a redone op re-enters the undo stack as a ref entry targeting the redo op (new_op_ref)', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])
        mockedUndoOp.mockResolvedValueOnce(
          ok(makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 6 })),
        )
        await useUndoStore.getState().undo('page1')
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])

        // Redo reverses the undo op (seq 6) and appends a redo op (seq 7) —
        // per the contract, that redo op's ref is the NEW undo target.
        mockedRedoPageOp.mockResolvedValueOnce(
          ok(makeUndoResult({ deviceId: 'dev1', seq: 6, newSeq: 7, isRedo: true })),
        )
        await useUndoStore.getState().redo('page1')

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toHaveLength(1)
        expect(pageState?.undoStack[0]?.refs).toEqual([ref(7)])
        expect(pageState?.redoStack).toEqual([])

        // The next Ctrl+Z re-undoes the redone action BY REF.
        mockedUndoOp.mockResolvedValueOnce(
          ok(makeUndoResult({ deviceId: 'dev1', seq: 7, newSeq: 8 })),
        )
        await useUndoStore.getState().undo('page1')
        expect(mockedUndoOp).toHaveBeenLastCalledWith(ref(7))
      })

      it.each([
        ['a created block, which comes back by a restore', 'create_block', 'restore_block'],
        ['an edit', 'edit_block', 'edit_block'],
      ])('names the change made by hand: %s', async (_name, made, redoneAs) => {
        const step = (seq: number, reversed_op_type: string, new_op_type: string) =>
          ok({ ...makeUndoResult({ deviceId: 'dev1', seq }), reversed_op_type, new_op_type })
        useUndoStore.getState().onNewAction('page1', [ref(5)])
        mockedUndoOp.mockResolvedValueOnce(step(5, made, 'delete_block'))
        mockedRedoPageOp.mockResolvedValueOnce(step(6, 'delete_block', redoneAs))
        mockedUndoOp.mockResolvedValueOnce(step(7, redoneAs, 'delete_block'))

        const { undo, redo } = useUndoStore.getState()
        const steps = [await undo('page1'), await redo('page1'), await undo('page1')]
        expect(steps).toEqual(
          [made, made, made].map((t) => expect.objectContaining({ changeType: t })),
        )
      })

      it('a group redo collects every redone op ref into ONE coalesced undo entry', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(1), ref(2), ref(3)])
          mockedUndoOps.mockResolvedValueOnce(
            ok([
              makeUndoResult({ deviceId: 'dev1', seq: 3, newSeq: 103 }),
              makeUndoResult({ deviceId: 'dev1', seq: 2, newSeq: 102 }),
              makeUndoResult({ deviceId: 'dev1', seq: 1, newSeq: 101 }),
            ]),
          )
          await useUndoStore.getState().undo('page1')

          // Redo replays oldest-first (101, 102, 103); each appends a redo op
          // (201, 202, 203) whose ref becomes part of the next undo target.
          mockedRedoPageOp
            .mockResolvedValueOnce(
              ok(makeUndoResult({ deviceId: 'dev1', seq: 101, newSeq: 201, isRedo: true })),
            )
            .mockResolvedValueOnce(
              ok(makeUndoResult({ deviceId: 'dev1', seq: 102, newSeq: 202, isRedo: true })),
            )
            .mockResolvedValueOnce(
              ok(makeUndoResult({ deviceId: 'dev1', seq: 103, newSeq: 203, isRedo: true })),
            )
          await useUndoStore.getState().redo('page1')

          const pageState = useUndoStore.getState().pages.get('page1')
          expect(pageState?.undoStack).toHaveLength(1)
          expect(pageState?.undoStack[0]?.refs).toEqual([ref(201), ref(202), ref(203)])

          // And the whole redone group re-undoes with ONE atomic undoOps
          // call, newest-first.
          mockedUndoOps.mockResolvedValueOnce(
            ok([
              makeUndoResult({ deviceId: 'dev1', seq: 203, newSeq: 303 }),
              makeUndoResult({ deviceId: 'dev1', seq: 202, newSeq: 302 }),
              makeUndoResult({ deviceId: 'dev1', seq: 201, newSeq: 301 }),
            ]),
          )
          await useUndoStore.getState().undo('page1')
          expect(mockedUndoOps).toHaveBeenLastCalledWith([ref(203), ref(202), ref(201)])
        } finally {
          vi.useRealTimers()
        }
      })
    })

    describe('error surfaces (Validation rejection leaves the stack consistent)', () => {
      it('undoOp rejection mutates nothing, warns, and the SAME ref is retried next time', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])

        const err = new Error('op (dev1, 5) is already reversed')
        mockedUndoOp.mockRejectedValueOnce(err)

        const returned = await useUndoStore.getState().undo('page1')

        expect(returned).toBeNull()
        expect(mockedLogger.error).toHaveBeenCalledWith(
          'UndoStore',
          'undo_op failed',
          { pageId: 'page1', refCount: 1 },
          err,
        )
        expect(mockedToastWarning).toHaveBeenCalledTimes(1)

        // Stack consistent: the entry was NOT consumed, no redo entry was
        // fabricated.
        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toHaveLength(1)
        expect(pageState?.undoStack[0]?.refs).toEqual([ref(5)])
        expect(pageState?.redoStack).toEqual([])
        expect(pageState?.redoGroupSizes).toEqual([])

        // A retry resubmits the SAME captured ref.
        mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 5 })))
        await useUndoStore.getState().undo('page1')
        expect(mockedUndoOp).toHaveBeenLastCalledWith(ref(5))
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
      })

      it('undoOps rejection (atomic-abort) leaves the coalesced entry intact', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(1), ref(2)])
        } finally {
          vi.useRealTimers()
        }

        mockedUndoOps.mockRejectedValueOnce(new Error('validation: bad ref in set'))
        const returned = await useUndoStore.getState().undo('page1')

        expect(returned).toBeNull()
        expect(mockedToastWarning).toHaveBeenCalledTimes(1)
        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toHaveLength(1)
        expect(pageState?.undoStack[0]?.refs).toEqual([ref(1), ref(2)])
        expect(pageState?.redoStack).toEqual([])
      })
    })

    describe('positional fallback preserved for ref-less flows', () => {
      it('a ref-less entry undoes via undoPageGroup and pops the entry', async () => {
        // A call site that does not thread refs (`set_todo_state`, the
        // multi-select loops, …) pushes a fallback entry.
        useUndoStore.getState().onNewAction('page1')

        mockedUndoPageGroup.mockResolvedValueOnce(ok(makeGroup(3, 3, 'dev1')))
        await useUndoStore.getState().undo('page1')

        expect(mockedUndoPageGroup).toHaveBeenCalledWith('page1', VISIT_START, UNDO_GROUP_WINDOW_MS)
        expect(mockedUndoOp).not.toHaveBeenCalled()
        expect(mockedUndoOps).not.toHaveBeenCalled()

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toEqual([])
        expect(pageState?.redoStack).toHaveLength(3)
        expect(pageState?.redoGroupSizes).toEqual([3])
      })

      it('mixed stack: positional fallback for the newer ref-less entry, then ref undo for the older entry', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(5)])
          // A batch action lands well past the window — its OWN entry.
          vi.setSystemTime(1_002_000)
          useUndoStore.getState().onNewAction('page1')
          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toHaveLength(2)
        } finally {
          vi.useRealTimers()
        }

        // First Ctrl+Z: the batch entry → positional path.
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 9 })]),
        )
        await useUndoStore.getState().undo('page1')
        expect(mockedUndoPageGroup).toHaveBeenCalledTimes(1)

        // Second Ctrl+Z: the ref entry beneath → exact captured ref.
        mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 5 })))
        await useUndoStore.getState().undo('page1')
        expect(mockedUndoOp).toHaveBeenCalledWith(ref(5))

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toEqual([])
      })
    })

    describe('resets drop captured refs', () => {
      it('reanchorAfterRemoteOps clears the ref stack (#731 conservative reset)', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])
        useUndoStore.getState().reanchorAfterRemoteOps('page1')

        const pageState = useUndoStore.getState().pages.get('page1')
        expect(pageState?.undoStack).toEqual([])
      })

      it('clearPage mid-flight drops the ref-undo result (#1677)', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])

        let resolveUndo: (r: ReturnType<typeof makeUndoResult>) => void = () => {}
        mockedUndoOp.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveUndo = (r) => resolve(ok(r))
            }),
        )

        const undoPromise = useUndoStore.getState().undo('page1')
        await Promise.resolve()
        useUndoStore.getState().clearPage('page1')

        resolveUndo(makeUndoResult({ deviceId: 'dev1', seq: 5 }))
        await undoPromise

        expect(useUndoStore.getState().canRedo('page1')).toBe(false)
      })
    })

    // -------------------------------------------------------------------------
    // A debounced blur-commit resolving mid-undo must NOT coalesce into
    // the entry the in-flight undo is reverting. Pre-fix `onNewAction` merged it
    // (same coalesceKey) into a NEW `{ refs: [...] }` object; the undo's
    // identity-based `withoutEntry` then missed it, stranding an already-
    // reversed ref on the surviving entry → every later Ctrl+Z atomically
    // aborted (`undo.batchUnavailable`), killing undo for the page.
    // -------------------------------------------------------------------------
    describe('#2912 — no coalescing into an in-flight-undo entry', () => {
      it('onNewAction (same coalesceKey) mid-undo pushes a FRESH entry, leaving the reverting entry intact', async () => {
        // E = the entry Ctrl+Z reverts: one captured ref, a content-edit key.
        useUndoStore.getState().onNewAction('page1', [ref(1)], 'edit:B')
        const E = useUndoStore.getState().pages.get('page1')?.undoStack[0]
        expect(E?.refs).toEqual([ref(1)])

        // Hold undoOp(E) pending → undoByRefs is in flight.
        let resolveUndo: (r: ReturnType<typeof makeUndoResult>) => void = () => {}
        mockedUndoOp.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveUndo = (r) => resolve(ok(r))
            }),
        )

        const undoPromise = useUndoStore.getState().undo('page1')
        await Promise.resolve()

        // A prior debounced blur-commit resolves DURING the in-flight undo,
        // carrying the SAME coalesceKey. Pre-fix this merged into E (E' =
        // { refs:[r1,r2] }); the fix pushes a fresh entry ABOVE E instead.
        useUndoStore.getState().onNewAction('page1', [ref(2)], 'edit:B')

        const midStack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(midStack).toHaveLength(2)
        // Fresh entry on top carries ONLY the new op (no merge).
        expect(midStack?.[0]?.refs).toEqual([ref(2)])
        // E survives UNMUTATED at index 1 — its identity is preserved so the
        // in-flight reconcile can still find and remove it.
        expect(midStack?.[1]).toBe(E)
        expect(midStack?.[1]?.refs).toEqual([ref(1)])

        // Undo settles: reverse of r1. E is removed by identity.
        resolveUndo(makeUndoResult({ deviceId: 'dev1', seq: 1, newSeq: 100 }))
        await undoPromise

        const after = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(after).toHaveLength(1)
        expect(after?.[0]?.refs).toEqual([ref(2)])

        // Follow-up Ctrl+Z reverts ONLY r2 — the already-reversed r1 is never
        // resubmitted, so no atomic-abort / undo.batchUnavailable.
        mockedUndoOp.mockResolvedValueOnce(
          ok(makeUndoResult({ deviceId: 'dev1', seq: 2, newSeq: 101 })),
        )
        await useUndoStore.getState().undo('page1')
        expect(mockedUndoOp).toHaveBeenLastCalledWith(ref(2))
        expect(mockedUndoOps).not.toHaveBeenCalled()
      })

      it('resumes normal same-key coalescing once the in-flight undo settles (guard is cleared)', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(1)], 'edit:B')

        mockedUndoOp.mockResolvedValueOnce(
          ok(makeUndoResult({ deviceId: 'dev1', seq: 1, newSeq: 100 })),
        )
        await useUndoStore.getState().undo('page1')
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])

        // No undo in flight now → same-key actions coalesce again as usual.
        useUndoStore.getState().onNewAction('page1', [ref(2)], 'edit:B')
        useUndoStore.getState().onNewAction('page1', [ref(3)], 'edit:B')

        const stack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(stack).toHaveLength(1)
        expect(stack?.[0]?.refs).toEqual([ref(2), ref(3)])
      })

      it('normal same-key coalescing is untouched when NO undo is in flight', () => {
        useUndoStore.getState().onNewAction('page1', [ref(1)], 'edit:B')
        useUndoStore.getState().onNewAction('page1', [ref(2)], 'edit:B')

        const stack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(stack).toHaveLength(1)
        expect(stack?.[0]?.refs).toEqual([ref(1), ref(2)])
      })
    })

    // The coalesce branch had NO size bound on the merged `refs`
    // array, unlike `MAX_UNDO_STACK`'s bound on entry COUNT (push branch).
    // `sameKeyGroup` is deliberately time-unbounded (a mid-typing debounced
    // commit session can run for minutes), so an unbounded merge could grow
    // past the backend's `MAX_REVERT_OPS` and wedge Ctrl+Z on that
    // page forever (see `MAX_COALESCED_UNDO_REFS` doc in `stores/undo.ts`).
    describe('#3323 — coalesced ref cap (MAX_COALESCED_UNDO_REFS)', () => {
      it('a merge that would cross the cap pushes a FRESH entry instead of growing the top one', () => {
        const bulk = Array.from({ length: MAX_COALESCED_UNDO_REFS - 1 }, (_, i) => ref(i))
        useUndoStore.getState().onNewAction('page1', bulk, 'edit:A')
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toHaveLength(1)

        // Same coalesce key (would normally merge unconditionally), but 2
        // more refs pushes the merged total 1 past the cap.
        useUndoStore.getState().onNewAction('page1', [ref(9001), ref(9002)], 'edit:A')

        const stack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(stack).toHaveLength(2)
        expect(stack?.[0]?.refs).toEqual([ref(9001), ref(9002)])
        expect(stack?.[1]?.refs).toEqual(bulk)
      })

      it('a merge landing exactly AT the cap still coalesces into one entry', () => {
        const bulk = Array.from({ length: MAX_COALESCED_UNDO_REFS - 1 }, (_, i) => ref(i))
        useUndoStore.getState().onNewAction('page1', bulk, 'edit:A')
        useUndoStore.getState().onNewAction('page1', [ref(9001)], 'edit:A')

        const stack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(stack).toHaveLength(1)
        expect(stack?.[0]?.refs).toHaveLength(MAX_COALESCED_UNDO_REFS)
      })

      it('a ref-less (positional-fallback) merge is never gated by the cap', () => {
        useUndoStore.getState().onNewAction('page1', undefined, 'batch:x')
        useUndoStore.getState().onNewAction('page1', undefined, 'batch:x')

        const stack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(stack).toHaveLength(1)
        expect(stack?.[0]?.refs).toBeNull()
      })
    })

    // A genuine `Validation` IPC rejection (oversized batch past the
    // backend's `MAX_REVERT_OPS`, a duplicate/already-reversed ref) can never
    // succeed on retry: resubmitting the identical entry fails identically
    // forever. `undoByRefs` must drop that dead entry so Ctrl+Z isn't
    // permanently wedged on the page — but a TRANSIENT failure (`pool_busy`,
    // a dropped IPC) must keep the entry intact for a retry.
    describe('#3323 — a genuine Validation rejection drops the dead entry', () => {
      it('undoOp: a "validation" AppError drops the entry from the stack', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])

        mockedUndoOp.mockRejectedValueOnce({
          kind: 'validation',
          message: 'op (dev1, 5) is already reversed',
        })

        const result = await useUndoStore.getState().undo('page1')

        expect(result).toBeNull()
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
      })

      it('undoOps: a "validation" AppError (oversized batch) drops the coalesced entry', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(1), ref(2)])

        mockedUndoOps.mockRejectedValueOnce({
          kind: 'validation',
          message: 'cannot undo 2 ops in a single batch (maximum is 5000)',
        })

        const result = await useUndoStore.getState().undo('page1')

        expect(result).toBeNull()
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
      })

      it('a TRANSIENT ("pool_busy") AppError does NOT drop the entry — it stays for retry', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])

        mockedUndoOp.mockRejectedValueOnce({ kind: 'pool_busy', message: 'pool exhausted' })

        const result = await useUndoStore.getState().undo('page1')

        expect(result).toBeNull()
        const stack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(stack).toHaveLength(1)
        expect(stack?.[0]?.refs).toEqual([ref(5)])
      })

      it('a plain (non-AppError) rejection does NOT drop the entry — it stays for retry', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])

        mockedUndoOp.mockRejectedValueOnce(new Error('network blip'))

        const result = await useUndoStore.getState().undo('page1')

        expect(result).toBeNull()
        const stack = useUndoStore.getState().pages.get('page1')?.undoStack
        expect(stack).toHaveLength(1)
        expect(stack?.[0]?.refs).toEqual([ref(5)])
      })
    })

    // An undo the backend refuses because it would revive a page
    // title or tag name its space has given away since says so, in the
    // refusal's own words, and keeps its entry: freeing the name makes the
    // same Ctrl+Z succeed. Every other failure keeps the generic copy.
    describe('#6051 — a refusal naming a taken name is shown in its own words', () => {
      const CLASH = "a tag named 'work' already exists in this space"
      const clash = { kind: 'validation', code: 'DuplicatePageTitle', message: CLASH }

      it('undoOp shows the refusal, not "Undo failed"', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])
        mockedUndoOp.mockRejectedValueOnce(clash)

        await useUndoStore.getState().undo('page1')

        expect(mockedToastWarning).toHaveBeenCalledWith(CLASH)
      })

      it('undoOps (a coalesced group) shows the refusal', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(1), ref(2)])
        mockedUndoOps.mockRejectedValueOnce(clash)

        await useUndoStore.getState().undo('page1')

        expect(mockedToastWarning).toHaveBeenCalledWith(CLASH)
      })

      it('any other refusal or failure keeps the generic copy', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])
        mockedUndoOp.mockRejectedValueOnce({ kind: 'validation', message: 'duplicate op ref' })
        await useUndoStore.getState().undo('page1')
        useUndoStore.getState().onNewAction('page1', [ref(6)])
        mockedUndoOp.mockRejectedValueOnce({ kind: 'pool_busy', message: 'pool exhausted' })
        await useUndoStore.getState().undo('page1')

        expect(mockedToastWarning.mock.calls).toEqual([
          ['Undo failed; nothing was undone.'],
          ['Undo failed; nothing was undone.'],
        ])
      })

      it('the positional group undo shows the refusal', async () => {
        mockedUndoPageGroup.mockRejectedValueOnce(clash)

        await useUndoStore.getState().undo('page1')

        expect(mockedToastWarning).toHaveBeenCalledWith(CLASH)
      })

      it('a redo the backend refuses shows the refusal', async () => {
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 6 })]),
        )
        await useUndoStore.getState().undo('page1')
        mockedRedoPageOp.mockRejectedValueOnce(clash)

        await useUndoStore.getState().redo('page1')

        expect(mockedToastWarning).toHaveBeenCalledWith(CLASH)
      })

      it('a refused undo keeps its entry, and the same Ctrl+Z works once the name is free', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(5)])
        mockedUndoOp.mockRejectedValueOnce(clash)

        expect(await useUndoStore.getState().undo('page1')).toBeNull()
        expect(useUndoStore.getState().pages.get('page1')?.undoStack[0]?.refs).toEqual([ref(5)])

        const restored = makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 100 })
        mockedUndoOp.mockResolvedValueOnce(ok(restored))
        expect(await useUndoStore.getState().undo('page1')).toMatchObject(restored)
        expect(mockedUndoOp.mock.calls).toEqual([[ref(5)], [ref(5)]])
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
      })

      it('a refused redo keeps its ref, and the same redo works once the name is free', async () => {
        mockedUndoPageGroup.mockResolvedValueOnce(
          ok([makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 6 })]),
        )
        await useUndoStore.getState().undo('page1')
        mockedRedoPageOp.mockRejectedValueOnce(clash)

        expect(await useUndoStore.getState().redo('page1')).toBeNull()
        expect(useUndoStore.getState().pages.get('page1')?.redoStack).toEqual([ref(6)])

        const redone = makeUndoResult({ deviceId: 'dev1', seq: 6, newSeq: 7, isRedo: true })
        mockedRedoPageOp.mockResolvedValueOnce(ok(redone))
        expect(await useUndoStore.getState().redo('page1')).toMatchObject(redone)
        expect(mockedRedoPageOp.mock.calls).toEqual([
          ['dev1', 6],
          ['dev1', 6],
        ])
      })
    })

    // Follow-up to #3323: the drop-dead-entry fix only covered a
    // `Validation` rejection. `NotFound` (missing op ref past the
    // `op_log_compact` retention window) and `NonReversible` (reverse-move
    // preflight failure) are equally PERMANENT — resubmitting the identical
    // entry fails identically forever — so an entry failing for either
    // reason must ALSO be dropped, or every subsequent Ctrl+Z on the page
    // fails identically: the exact pre-#3323 wedge. Each test below asserts
    // the property that actually defines "wedged": a SUBSEQUENT undo call
    // (on the entry left underneath) must still succeed — not merely that
    // the first call didn't throw.
    describe('#3353 — NotFound and NonReversible revert failures also drop the dead entry', () => {
      it('undoOp: a "not_found" AppError drops the entry, AND a subsequent undo still works', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(5)])
          // Past the coalesce window → a distinct second entry underneath.
          vi.setSystemTime(1_000_000 + UNDO_GROUP_WINDOW_MS + 1)
          useUndoStore.getState().onNewAction('page1', [ref(9)])
          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toHaveLength(2)

          mockedUndoOp.mockRejectedValueOnce({
            kind: 'not_found',
            message: 'op (dev1, 9) not found',
          })

          const firstResult = await useUndoStore.getState().undo('page1')
          expect(firstResult).toBeNull()

          // The dead top entry (ref 9) is dropped, NOT the surviving one —
          // no orphan/duplicate, next entry now on top.
          const afterFirst = useUndoStore.getState().pages.get('page1')
          expect(afterFirst?.undoStack).toHaveLength(1)
          expect(afterFirst?.undoStack[0]?.refs).toEqual([ref(5)])
          expect(afterFirst?.redoStack).toEqual([])

          // The property a "wedge" violates: Ctrl+Z again must actually
          // succeed against the entry left underneath, not fail identically.
          mockedUndoOp.mockResolvedValueOnce(
            ok(makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 100 })),
          )
          const secondResult = await useUndoStore.getState().undo('page1')

          expect(mockedUndoOp).toHaveBeenLastCalledWith(ref(5))
          expect(secondResult).not.toBeNull()
          const afterSecond = useUndoStore.getState().pages.get('page1')
          expect(afterSecond?.undoStack).toEqual([])
          expect(afterSecond?.redoStack).toEqual([{ device_id: 'dev1', seq: 100 }])
        } finally {
          vi.useRealTimers()
        }
      })

      it('undoOps: a "not_found" AppError (coalesced batch) drops the coalesced entry', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(1), ref(2)])

        mockedUndoOps.mockRejectedValueOnce({
          kind: 'not_found',
          message: 'op (dev1, 2) not found',
        })

        const result = await useUndoStore.getState().undo('page1')

        expect(result).toBeNull()
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
      })

      it('undoOp: a "non_reversible" AppError drops the entry, AND a subsequent undo still works', async () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(2_000_000)
          useUndoStore.getState().onNewAction('page1', [ref(5)])
          vi.setSystemTime(2_000_000 + UNDO_GROUP_WINDOW_MS + 1)
          useUndoStore.getState().onNewAction('page1', [ref(9)])
          expect(useUndoStore.getState().pages.get('page1')?.undoStack).toHaveLength(2)

          mockedUndoOp.mockRejectedValueOnce({
            kind: 'non_reversible',
            message: 'reverse move would create a cycle',
          })

          const firstResult = await useUndoStore.getState().undo('page1')
          expect(firstResult).toBeNull()

          const afterFirst = useUndoStore.getState().pages.get('page1')
          expect(afterFirst?.undoStack).toHaveLength(1)
          expect(afterFirst?.undoStack[0]?.refs).toEqual([ref(5)])
          expect(afterFirst?.redoStack).toEqual([])

          mockedUndoOp.mockResolvedValueOnce(
            ok(makeUndoResult({ deviceId: 'dev1', seq: 5, newSeq: 200 })),
          )
          const secondResult = await useUndoStore.getState().undo('page1')

          expect(mockedUndoOp).toHaveBeenLastCalledWith(ref(5))
          expect(secondResult).not.toBeNull()
          const afterSecond = useUndoStore.getState().pages.get('page1')
          expect(afterSecond?.undoStack).toEqual([])
          expect(afterSecond?.redoStack).toEqual([{ device_id: 'dev1', seq: 200 }])
        } finally {
          vi.useRealTimers()
        }
      })

      it('undoOps: a "non_reversible" AppError (coalesced batch) drops the coalesced entry', async () => {
        useUndoStore.getState().onNewAction('page1', [ref(3), ref(4)])

        mockedUndoOps.mockRejectedValueOnce({
          kind: 'non_reversible',
          message: 'reinserted parent no longer exists',
        })

        const result = await useUndoStore.getState().undo('page1')

        expect(result).toBeNull()
        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toEqual([])
      })
    })
  })

  // ---------------------------------------------------------------------------
  // undoDeleteOf (finding 42; #4328)
  //
  // Moved wholesale from SortableBlock's `undoSwipeDelete`: the swipe-delete
  // toast's Undo is pinned to the delete op it promises to reverse, not a
  // positional group undo. Tapping the toast first blurs any dirty
  // roving editor, whose flush lands a fresh `edit_block` op ON TOP of the
  // delete — a naive positional undo would reverse that edit (or group it with
  // the delete) instead.
  //
  // "pinned" used to mean "at the delete's INDEX in
  // `listPageHistory`", fed into a positional undo depth. The two queries do
  // not admit the same op-log rows (`list_page_history` has no
  // `is_undo = 0` / `is_replicated = 0` filter; the undo queries have both),
  // so the mapping skewed by one per reverse op and per foreign audit row.
  // It now means "at the delete's `(device_id, seq)`", submitted to `undoOp`.
  // The `[index, index + 1]` probe window and its `redoPageOp` rollback are
  // gone with it: there is nothing left to probe.
  // ---------------------------------------------------------------------------
  describe('discard (#7214)', () => {
    const ref = (seq: number) => ({ device_id: 'dev1', seq })
    const page = () => useUndoStore.getState().pages.get('page1')

    /** An earlier action, then a card's create and one edit of it, as the canvas records them. */
    function recordCardOverAction() {
      useUndoStore.getState().onNewAction('page1', [ref(1)])
      const before = page()?.undoStack[0]
      useUndoStore.getState().onNewAction('page1', [ref(5)], 'edit:C', { merge: false })
      return before
    }

    it('reverts the entry of its key in one call, newest first, quietly and with nothing to redo', async () => {
      const before = recordCardOverAction()
      useUndoStore.getState().onNewAction('page1', [ref(6)], 'edit:C')
      mockedUndoOps.mockResolvedValueOnce(ok(makeGroup(6, 2)))

      expect(await useUndoStore.getState().discard('page1', 'edit:C', [ref(5)])).toBe(true)

      expect(mockedUndoOps).toHaveBeenCalledWith([ref(6), ref(5)])
      expect(page()?.undoStack).toEqual([before])
      expect(page()?.redoStack).toEqual([])
      expect(page()?.redoGroupSizes).toEqual([])
      expect(useUndoStore.getState().canRedo('page1')).toBe(false)
      expect(mockedToastDefault).not.toHaveBeenCalled()
      expect(mockedToastWarning).not.toHaveBeenCalled()
    })

    it('reverts every entry of its key, as an edit past the coalesce cap leaves two', async () => {
      const before = recordCardOverAction()
      const typed = Array.from({ length: MAX_COALESCED_UNDO_REFS }, (_, i) => ref(6 + i))
      useUndoStore.getState().onNewAction('page1', typed, 'edit:C')
      expect(page()?.undoStack).toHaveLength(3)
      mockedUndoOps.mockResolvedValueOnce(ok(makeGroup(5 + typed.length, typed.length + 1)))

      expect(await useUndoStore.getState().discard('page1', 'edit:C', [ref(5)])).toBe(true)

      expect(mockedUndoOps).toHaveBeenCalledWith([...typed.toReversed(), ref(5)])
      expect(page()?.undoStack).toEqual([before])
    })

    it('reverts a create alone by its one ref', async () => {
      const before = recordCardOverAction()
      mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 5 })))

      expect(await useUndoStore.getState().discard('page1', 'edit:C', [ref(5)])).toBe(true)

      expect(mockedUndoOp).toHaveBeenCalledWith(ref(5))
      expect(page()?.undoStack).toEqual([before])
    })

    it('with no entry of its key, reverts the refs it was given and leaves the stacks', async () => {
      useUndoStore.getState().onNewAction('page1', [ref(1)])
      mockedUndoPageGroup.mockResolvedValueOnce(ok([makeUndoResult({ deviceId: 'dev1', seq: 0 })]))
      useUndoStore.getState().onNewAction('page1')
      await useUndoStore.getState().undo('page1')
      const { undoStack, redoStack, redoGroupSizes } = page() ?? {}
      mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 5 })))

      expect(await useUndoStore.getState().discard('page1', 'edit:C', [ref(5)])).toBe(true)

      expect(mockedUndoOp).toHaveBeenCalledWith(ref(5))
      expect(page()?.undoStack).toEqual(undoStack)
      expect(page()?.redoStack).toEqual(redoStack)
      expect(page()?.redoGroupSizes).toEqual(redoGroupSizes)
    })

    // The view going clears the page's stack before the card's last save lands.
    it('with the stack reset under its action, reverts the refs it was given with the entry a later save started', async () => {
      useUndoStore.getState().onNewAction('page1', [ref(5)], 'edit:C', { merge: false })
      useUndoStore.getState().clearPage('page1')
      useUndoStore.getState().onNewAction('page1', [ref(6)], 'edit:C')
      mockedUndoOps.mockResolvedValueOnce(ok(makeGroup(6, 2)))

      expect(await useUndoStore.getState().discard('page1', 'edit:C', [ref(5)])).toBe(true)

      expect(mockedUndoOps).toHaveBeenCalledWith([ref(6), ref(5)])
      expect(page()?.undoStack).toEqual([])
    })

    it('reverts and removes the entry of its key from below the top, where another card left it', async () => {
      const before = recordCardOverAction()
      const created = page()?.undoStack[0]
      useUndoStore.getState().onNewAction('page1', [ref(8)], 'edit:D', { merge: false })
      const other = page()?.undoStack[0]
      mockedUndoOp.mockResolvedValueOnce(ok(makeUndoResult({ deviceId: 'dev1', seq: 5 })))

      expect(await useUndoStore.getState().discard('page1', 'edit:C', [ref(5)])).toBe(true)

      expect(mockedUndoOp).toHaveBeenCalledWith(ref(5))
      expect(page()?.undoStack).toEqual([other, before])
      expect(page()?.undoStack).not.toContain(created)
    })

    it('a refused revert resolves false and keeps the entry', async () => {
      recordCardOverAction()
      const stack = page()?.undoStack
      mockedUndoOp.mockResolvedValueOnce({
        status: 'error',
        error: { kind: 'database', message: 'x' },
      })

      expect(await useUndoStore.getState().discard('page1', 'edit:C', [ref(5)])).toBe(false)

      expect(page()?.undoStack).toEqual(stack)
      expect(mockedToastWarning).not.toHaveBeenCalled()
    })
  })

  describe('undoDeleteOf (#2901, finding 42; #4328)', () => {
    const DELETE_REF = { device_id: 'dev-1', seq: 5 }
    // `undoDeleteOf` does not reach into `@/stores/page-blocks` itself (that
    // would close an `undo.ts <-> page-blocks.ts` import cycle);
    // the caller supplies the page reload as a callback, so tests pass this
    // mock directly as the third argument instead of mocking `getPageStore`.
    const mockLoad = vi.fn().mockResolvedValue(undefined)

    function historyEntry(
      opType: string,
      blockId: string,
      opRef: { device_id: string; seq: number },
      isReplicated = false,
    ): HistoryEntry {
      return {
        device_id: opRef.device_id,
        seq: opRef.seq,
        op_type: opType,
        payload: JSON.stringify({ block_id: blockId }),
        created_at: 1000 + opRef.seq,
        is_replicated: isReplicated,
        agent: null,
      }
    }

    function historyPage(items: HistoryEntry[]): PageResponse<HistoryEntry> {
      return { items, next_cursor: null, has_more: false, total_count: null }
    }

    beforeEach(() => {
      mockLoad.mockClear()
      // The history scan carries the active space.
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    })

    // No active space: the undo is refused before any IPC.
    it('refuses without an active space: no history scan, no undo op', async () => {
      useSpaceStore.setState({ currentSpaceId: null })

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedListPageHistory).not.toHaveBeenCalled()
      expect(mockedUndoOp).not.toHaveBeenCalled()
      expect(mockLoad).not.toHaveBeenCalled()
    })

    it('undoes the delete by its exact (device_id, seq) ref', async () => {
      mockedListPageHistory.mockResolvedValue(
        ok(historyPage([historyEntry('delete_block', 'BLOCK_SWIPE', DELETE_REF)])),
      )
      mockedUndoOp.mockResolvedValue(ok(makeUndoResult({ deviceId: 'dev-1', seq: 5 })))

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedUndoOp).toHaveBeenCalledExactlyOnceWith(DELETE_REF)
      expect(mockedRedoPageOp).not.toHaveBeenCalled()
    })

    it('targets the delete, not the op above it, when the tap-time flush landed an edit on top', async () => {
      // Newest-first page history at tap time: the tap's own blur-flush edit
      // of ANOTHER block sits above the delete.
      mockedListPageHistory.mockResolvedValue(
        ok(
          historyPage([
            historyEntry('edit_block', 'BLOCK_EDITED', { device_id: 'dev-1', seq: 6 }),
            historyEntry('delete_block', 'BLOCK_SWIPE', DELETE_REF),
          ]),
        ),
      )
      mockedUndoOp.mockResolvedValue(ok(makeUndoResult({ deviceId: 'dev-1', seq: 5 })))

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedUndoOp).toHaveBeenCalledExactlyOnceWith(DELETE_REF)
    })

    // ------------------------------------------------------------------
    // The case the issue names: ONE prior undo.
    //
    // `listPageHistory` returns EVERY row (no `is_undo` filter), so the reverse
    // op a prior Ctrl+Z appended sits in the list but not in the undo walk, and
    // the delete's LIST index (1) would address the wrong row in the WALK (the
    // older edit at seq 5). The ref-addressed undo reverses the delete itself.
    // ------------------------------------------------------------------
    it('targets the right op after a prior undo already appended a reverse row (#4328)', async () => {
      const REVERSE_ROW = { device_id: 'dev-1', seq: 7 }
      const SWIPE_DELETE = { device_id: 'dev-1', seq: 6 }
      const OLDER_EDIT = { device_id: 'dev-1', seq: 5 }

      // Newest-first, exactly as `list_page_history` returns it.
      mockedListPageHistory.mockResolvedValue(
        ok(
          historyPage([
            // The reverse op a prior Ctrl+Z appended (`is_undo = 1` in the
            // op-log). `HistoryEntry` does not expose that flag — which is
            // precisely why the old client-side index could not compensate.
            historyEntry('edit_block', 'BLOCK_EDITED', REVERSE_ROW),
            historyEntry('delete_block', 'BLOCK_SWIPE', SWIPE_DELETE),
            historyEntry('edit_block', 'BLOCK_EDITED', OLDER_EDIT),
          ]),
        ),
      )

      // Seqs left reversed at the end of the interaction — the NET effect, so
      // a mis-undo that gets rolled back does not count. `new_op_ref.seq` is
      // `100 + seq`, which is how `redoPageOp` finds what to un-reverse.
      const reversed: number[] = []

      mockedUndoOp.mockImplementation((opRef: OpRef) => {
        reversed.push(opRef.seq)
        return Promise.resolve(
          ok(
            makeUndoResult({ deviceId: opRef.device_id, seq: opRef.seq, newSeq: 100 + opRef.seq }),
          ),
        )
      })
      mockedRedoPageOp.mockImplementation((_undoDeviceId: string, undoSeq: number) => {
        const at = reversed.indexOf(undoSeq - 100)
        if (at >= 0) reversed.splice(at, 1)
        return Promise.resolve(
          ok(makeUndoResult({ deviceId: 'dev-1', seq: undoSeq, isRedo: true })),
        )
      })

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      // The substantive claim: the swipe's own delete (seq 6) is what ends up
      // reversed, and nothing else does.
      expect(reversed).toEqual([SWIPE_DELETE.seq])
      expect(mockedUndoOp).toHaveBeenCalledExactlyOnceWith(SWIPE_DELETE)
      expect(mockedRedoPageOp).not.toHaveBeenCalled()
      expect(mockedToastError).not.toHaveBeenCalled()
      expect(mockLoad).toHaveBeenCalledTimes(1)
    })

    // A peer's delete of the same block lands as an append-only AUDIT
    // row (`is_replicated = 1`, migration 0099): listed, never applied here,
    // and rejected outright by `undo_op`. Selecting it would make the toast a
    // guaranteed error (and, pre-#4328, shifted the positional index by one).
    // Non-tautology: dropping the `!entry.is_replicated` guard picks seq 9.
    it('skips a replicated foreign delete of the same block and undoes the local one', async () => {
      const FOREIGN_DELETE = { device_id: 'peer-9', seq: 9 }
      const LOCAL_DELETE = { device_id: 'dev-1', seq: 4 }
      mockedListPageHistory.mockResolvedValue(
        ok(
          historyPage([
            historyEntry('delete_block', 'BLOCK_SWIPE', FOREIGN_DELETE, true),
            historyEntry('delete_block', 'BLOCK_SWIPE', LOCAL_DELETE),
          ]),
        ),
      )
      mockedUndoOp.mockResolvedValue(ok(makeUndoResult({ deviceId: 'dev-1', seq: 4 })))

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedUndoOp).toHaveBeenCalledExactlyOnceWith(LOCAL_DELETE)
    })

    it('on success: clears the redo, notifies, and refreshes the page store', async () => {
      mockedListPageHistory.mockResolvedValue(
        ok(historyPage([historyEntry('delete_block', 'BLOCK_SWIPE', DELETE_REF)])),
      )
      mockedUndoOp.mockResolvedValue(ok(makeUndoResult({ deviceId: 'dev-1', seq: 5 })))

      // What a prior Ctrl+Z leaves to redo. This undo bypasses the stacks, so it has to clear it.
      useUndoStore.setState({
        pages: new Map([
          [
            'page1',
            {
              undoStack: [],
              redoStack: [{ device_id: 'dev-1', seq: 99 }],
              redoGroupSizes: [1],
            },
          ],
        ]),
      })

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      const pageState = useUndoStore.getState().pages.get('page1')
      expect(pageState?.redoStack).toEqual([])
      expect(pageState?.redoGroupSizes).toEqual([])

      expect(mockedToastDefault).toHaveBeenCalledExactlyOnceWith('Undid delete', { duration: 1500 })
      expect(mockedAnnounce).not.toHaveBeenCalled()
      expect(mockedToastError).not.toHaveBeenCalled()
      expect(mockLoad).toHaveBeenCalledTimes(1)
    })

    it('surfaces an error (and does not undo) when the delete op cannot be found', async () => {
      mockedListPageHistory.mockResolvedValue(
        ok(
          historyPage([historyEntry('edit_block', 'BLOCK_OTHER', { device_id: 'dev-1', seq: 9 })]),
        ),
      )

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedUndoOp).not.toHaveBeenCalled()
      expect(mockedToastError).toHaveBeenCalledTimes(1)
      expect(mockedLogger.warn).toHaveBeenCalledWith(
        'UndoStore',
        'swipe-delete undo: delete op not found in page history',
        { pageId: 'page1', blockId: 'BLOCK_SWIPE' },
      )
      expect(mockedToastDefault).not.toHaveBeenCalled()
    })

    it('surfaces an error when the history read rejects (IPC failure path)', async () => {
      const err = new Error('backend down')
      mockedListPageHistory.mockRejectedValue(err)

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedUndoOp).not.toHaveBeenCalled()
      expect(mockedToastError).toHaveBeenCalledTimes(1)
      expect(mockedLogger.error).toHaveBeenCalledWith(
        'UndoStore',
        'swipe-delete undo failed',
        { pageId: 'page1', blockId: 'BLOCK_SWIPE' },
        err,
      )
    })

    // Restoring the swiped block would revive a taken name: the
    // toast says so instead of "Undo failed".
    it('shows the refusal in its own words when undoOp refuses a taken name', async () => {
      mockedListPageHistory.mockResolvedValue(
        ok(historyPage([historyEntry('delete_block', 'BLOCK_SWIPE', DELETE_REF)])),
      )
      const message = "a page titled 'Home' already exists in this space"
      mockedUndoOp.mockRejectedValue({ kind: 'validation', code: 'DuplicatePageTitle', message })

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedToastError).toHaveBeenCalledWith(message)
    })

    // The backend's reject rules now land on the exact row the toast
    // promised (replicated / already-reversed / is-an-undo-op). Nothing is
    // retried and nothing is rolled back: `undoOp` is atomic, so a rejection
    // means nothing was applied.
    it('surfaces an error, without any rollback, when undoOp rejects the target', async () => {
      mockedListPageHistory.mockResolvedValue(
        ok(historyPage([historyEntry('delete_block', 'BLOCK_SWIPE', DELETE_REF)])),
      )
      const err = new Error('already reversed')
      mockedUndoOp.mockRejectedValue(err)

      await useUndoStore.getState().undoDeleteOf('page1', 'BLOCK_SWIPE', mockLoad)

      expect(mockedRedoPageOp).not.toHaveBeenCalled()
      expect(mockLoad).not.toHaveBeenCalled()
      expect(mockedToastError).toHaveBeenCalledTimes(1)
      expect(mockedLogger.error).toHaveBeenCalledWith(
        'UndoStore',
        'swipe-delete undo failed',
        { pageId: 'page1', blockId: 'BLOCK_SWIPE' },
        err,
      )
    })

    // The batch bar's Undo: the refs one batch delete returned, undone
    // as they are, with no history scan.
    describe('a batch delete', () => {
      const ROOT_A = { device_id: 'dev-1', seq: 6 }
      const ROOT_B = { device_id: 'dev-1', seq: 7 }

      it('undoes the refs in one undoOps, newest first, without a history scan', async () => {
        mockedUndoOps.mockResolvedValue(
          ok([makeUndoResult({ seq: 7 }), makeUndoResult({ seq: 6 })]),
        )

        await useUndoStore.getState().undoDeleteOf('page1', [ROOT_A, ROOT_B], mockLoad)

        expect(mockedUndoOps).toHaveBeenCalledExactlyOnceWith([ROOT_B, ROOT_A])
        expect(mockedListPageHistory).not.toHaveBeenCalled()
        expect(mockedUndoOp).not.toHaveBeenCalled()
        expect(mockedToastError).not.toHaveBeenCalled()
        expect(mockedToastDefault).toHaveBeenCalledExactlyOnceWith('Undid delete', {
          duration: 1500,
        })
        expect(mockLoad).toHaveBeenCalledTimes(1)
      })

      // `undo_ops` refuses more than `MAX_REVERT_OPS` refs in one call.
      it('undoes more refs than one undoOps takes in chunks within the cap, newest chunk first', async () => {
        const refs = Array.from({ length: MAX_REVERT_OPS + 1 }, (_, i) => ({
          device_id: 'dev-1',
          seq: i + 1,
        }))
        mockedUndoOps.mockImplementation(async (chunk: OpRef[]) =>
          chunk.length > MAX_REVERT_OPS
            ? Promise.reject(new Error('more than one undo can take back'))
            : ok(chunk.map((ref) => makeUndoResult({ seq: ref.seq }))),
        )
        mockedUndoOp.mockImplementation(async (ref: OpRef) => ok(makeUndoResult({ seq: ref.seq })))

        await useUndoStore.getState().undoDeleteOf('page1', refs, mockLoad)

        const newestFirst = refs.toReversed()
        expect(mockedUndoOps).toHaveBeenCalledExactlyOnceWith(newestFirst.slice(0, MAX_REVERT_OPS))
        expect(mockedUndoOp).toHaveBeenCalledExactlyOnceWith(newestFirst[MAX_REVERT_OPS])
        expect(mockedToastError).not.toHaveBeenCalled()
        expect(mockLoad).toHaveBeenCalledTimes(1)
      })

      it('takes what it undid off the stack, so the next Ctrl+Z goes on below it (#7599)', async () => {
        const TYPED = { device_id: 'dev-1', seq: 3 }
        const { onNewAction, undo, undoDeleteOf } = useUndoStore.getState()
        onNewAction('page1', [TYPED], undefined, { merge: false })
        // The delete's refs share an entry with an edit of the same moment, which stays.
        onNewAction('page1', [ROOT_A, { device_id: 'dev-1', seq: 9 }, ROOT_B], undefined, {
          merge: false,
        })
        onNewAction('page1', [ROOT_A], undefined, { merge: false })
        mockedUndoOps.mockResolvedValue(ok([makeUndoResult({ seq: 5 }), makeUndoResult()]))

        await undoDeleteOf('page1', [ROOT_A, ROOT_B], mockLoad)

        expect(
          useUndoStore
            .getState()
            .pages.get('page1')
            ?.undoStack.map((entry) => entry.refs),
        ).toEqual([[{ device_id: 'dev-1', seq: 9 }], [TYPED]])

        mockedUndoOp.mockImplementation(async (ref: OpRef) => ok(makeUndoResult({ seq: ref.seq })))
        await undo('page1')
        await undo('page1')
        mockedUndoPageGroup.mockResolvedValueOnce(ok([]))
        expect(await undo('page1')).toBe(NOTHING_LEFT)
        expect(mockedToastWarning).not.toHaveBeenCalled()
      })

      it('leaves an entry without refs where it is', async () => {
        const { onNewAction, undoDeleteOf } = useUndoStore.getState()
        onNewAction('page1')
        onNewAction('page1', [ROOT_A, ROOT_B], undefined, { merge: false })
        mockedUndoOps.mockResolvedValue(ok([makeUndoResult({ seq: 5 }), makeUndoResult()]))

        await undoDeleteOf('page1', [ROOT_A, ROOT_B], mockLoad)

        expect(useUndoStore.getState().pages.get('page1')?.undoStack).toMatchObject([
          { refs: null },
        ])
      })

      it('a refused later chunk leaves its own refs on the stack', async () => {
        const refs = Array.from({ length: MAX_REVERT_OPS + 2 }, (_, i) => ({
          device_id: 'dev-1',
          seq: i + 1,
        }))
        useUndoStore.getState().onNewAction('page1', refs)
        mockedUndoOps
          .mockResolvedValueOnce(ok([makeUndoResult({ seq: 1 })]))
          .mockRejectedValueOnce(new Error('already reversed'))

        await useUndoStore.getState().undoDeleteOf('page1', refs, mockLoad)

        expect(useUndoStore.getState().pages.get('page1')?.undoStack[0]?.refs).toEqual(
          refs.slice(0, 2),
        )
      })

      it('a refused later chunk reports failure and reloads what the earlier chunk restored', async () => {
        const refs = Array.from({ length: MAX_REVERT_OPS + 2 }, (_, i) => ({
          device_id: 'dev-1',
          seq: i + 1,
        }))
        mockedUndoOps
          .mockResolvedValueOnce(ok([makeUndoResult({ seq: 1 })]))
          .mockRejectedValueOnce(new Error('already reversed'))

        await useUndoStore.getState().undoDeleteOf('page1', refs, mockLoad)

        expect(mockedUndoOps).toHaveBeenCalledTimes(2)
        expect(mockedToastError).toHaveBeenCalledTimes(1)
        expect(mockedToastDefault).not.toHaveBeenCalled()
        expect(mockLoad).toHaveBeenCalledTimes(1)
      })

      it('surfaces an error and reloads nothing when undoOps rejects', async () => {
        mockedUndoOps.mockRejectedValue(new Error('already reversed'))

        await useUndoStore.getState().undoDeleteOf('page1', [ROOT_A, ROOT_B], mockLoad)

        expect(mockedToastError).toHaveBeenCalledTimes(1)
        expect(mockedToastDefault).not.toHaveBeenCalled()
        expect(mockLoad).not.toHaveBeenCalled()
      })
    })
  })
})

// ---------------------------------------------------------------------------
// isWithinUndoGroup
// ---------------------------------------------------------------------------

describe('isWithinUndoGroup', () => {
  it('returns true for timestamps 50ms apart', () => {
    expect(isWithinUndoGroup('2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.050Z')).toBe(true)
  })

  it('returns false for timestamps 800ms apart', () => {
    expect(isWithinUndoGroup('2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.800Z')).toBe(false)
  })

  it('returns true for timestamps exactly at the boundary (500ms)', () => {
    expect(isWithinUndoGroup('2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.500Z')).toBe(true)
  })

  it('returns false for timestamps 501ms apart', () => {
    expect(isWithinUndoGroup('2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.501Z')).toBe(false)
  })

  it('returns false when either timestamp is invalid', () => {
    expect(isWithinUndoGroup('not-a-date', '2024-01-01T00:00:00.000Z')).toBe(false)
    expect(isWithinUndoGroup('2024-01-01T00:00:00.000Z', 'also-invalid')).toBe(false)
  })

  it('is order-independent (uses absolute difference)', () => {
    expect(isWithinUndoGroup('2024-01-01T00:00:00.100Z', '2024-01-01T00:00:00.000Z')).toBe(true)
  })

  it('uses UNDO_GROUP_WINDOW_MS constant (500ms)', () => {
    expect(UNDO_GROUP_WINDOW_MS).toBe(500)
  })
})

describe('latestUndoEntry', () => {
  beforeEach(() => {
    useUndoStore.setState({ pages: new Map() })
  })

  it("is the page's newest undo entry", () => {
    const newer = { refs: [{ device_id: 'device1', seq: 2 }], at: 2 }
    const older = { refs: [{ device_id: 'device1', seq: 1 }], at: 1 }
    useUndoStore.setState({
      pages: new Map([['page1', { undoStack: [newer, older], redoStack: [], redoGroupSizes: [] }]]),
    })

    expect(latestUndoEntry('page1')).toBe(newer)
  })

  it('is undefined while a write that shows has yet to push its entry', () => {
    const entry = { refs: [{ device_id: 'device1', seq: 1 }], at: 1 }
    useUndoStore.setState({
      pages: new Map([
        ['page1', { undoStack: [entry], redoStack: [], undoDepth: 0, redoGroupSizes: [] }],
      ]),
    })

    const recorded = holdUndo('page1')
    expect(latestUndoEntry('page1')).toBeUndefined()
    recorded()
    expect(latestUndoEntry('page1')).toBe(entry)
  })

  it('is undefined for a page with an empty undo stack or no undo state', () => {
    useUndoStore.setState({
      pages: new Map([['page1', { undoStack: [], redoStack: [], redoGroupSizes: [] }]]),
    })

    expect(latestUndoEntry('page1')).toBeUndefined()
    expect(latestUndoEntry('page2')).toBeUndefined()
  })
})
