/**
 * A mock restore takes back the delete of every block above, not just the one
 * that took the block (`LoroEngine::apply_restore_from`).
 *
 * The case needs two deletes: a child, and later its parent. The parent's
 * leaves the child its own, older `deleted_at`, so the walk down from the child
 * never reaches the parent; restoring the child alone would leave it live under
 * a deleted parent, in neither the tree nor the Trash.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { restoreCohort } from '@/lib/tauri-mock/cohort'
import { dispatch } from '@/lib/tauri-mock/handlers'
import {
  blockTags,
  blocks,
  makeBlock,
  opLog,
  properties,
  propertyDefs,
} from '@/lib/tauri-mock/seed'

const PAGE = '00000000000000000000PAGEZZ'
const GP = '000000000000000000000000GP'
const P = '0000000000000000000000000P'
const C = '0000000000000000000000000C'
const GC = '000000000000000000000000GC'
const SIB = '00000000000000000000000SIB'

interface Ref {
  device_id: string
  seq: number
}
interface WithOpsResp {
  op_refs: Ref[]
  [key: string]: unknown
}

/**
 * PAGE
 *  └─ GP
 *      └─ P
 *          ├─ C
 *          │   └─ GC
 *          └─ SIB
 */
function seedSubtree(): void {
  blocks.clear()
  properties.clear()
  blockTags.clear()
  propertyDefs.clear()
  opLog.length = 0

  blocks.set(PAGE, makeBlock(PAGE, 'page', 'Test Page', null, 0))
  blocks.set(GP, makeBlock(GP, 'content', 'GP', PAGE, 1))
  blocks.set(P, makeBlock(P, 'content', 'P', GP, 1))
  blocks.set(C, makeBlock(C, 'content', 'C', P, 1))
  blocks.set(GC, makeBlock(GC, 'content', 'GC', C, 1))
  blocks.set(SIB, makeBlock(SIB, 'content', 'SIB', P, 2))
}

function deletedAt(id: string): unknown {
  return blocks.get(id)?.['deleted_at']
}

function liveIds(): string[] {
  return [...blocks.values()].filter((b) => !b['deleted_at']).map((b) => b['id'] as string)
}

/**
 * Delete C (its own cohort), then delete GP — whose active cascade skips C and
 * GC, so the ancestors P/GP carry a DIFFERENT marker than C/GC.
 */
function deleteChildThenAncestors(): void {
  dispatch('delete_block', { blockId: C })
  dispatch('delete_block', { blockId: GP })
}

describe('#3693 — restore takes back the deletes above', () => {
  beforeEach(seedSubtree)

  it('sets up two independent cohorts (precondition for every case below)', () => {
    deleteChildThenAncestors()
    // C's cascade took C + GC; GP's cascade took GP, P, SIB but NOT the
    // already-deleted C/GC (DescendantWalkFilter::Active skips them).
    expect(deletedAt(C)).toBe(deletedAt(GC))
    expect(deletedAt(GP)).toBe(deletedAt(P))
    expect(deletedAt(GP)).toBe(deletedAt(SIB))
    expect(deletedAt(C)).not.toBe(deletedAt(GP))
  })

  it('restore_block of a block under a deleted parent revives all that delete took', () => {
    deleteChildThenAncestors()

    const res = dispatch('restore_block', { blockId: C }) as Record<string, unknown>

    // C's own cohort (C + GC) is back…
    expect(deletedAt(C)).toBeFalsy()
    expect(deletedAt(GC)).toBeFalsy()
    // …AND so is all that the delete of the block above took. Before #3693 P
    // and GP stayed deleted and C was a live orphan.
    expect(liveIds().toSorted()).toEqual([C, GC, GP, P, PAGE, SIB].toSorted())

    // `restored_count` is what was asked for (C + GC), not what is above it.
    expect(res['restored_count']).toBe(2)
  })

  it('stops at the nearest live block above', () => {
    dispatch('delete_block', { blockId: C })
    dispatch('delete_block', { blockId: P })
    expect(deletedAt(GP)).toBeFalsy()

    dispatch('restore_block', { blockId: C })

    expect(deletedAt(P)).toBeFalsy()
    expect(deletedAt(GP)).toBeFalsy()
    expect(deletedAt(SIB)).toBeFalsy()
  })

  it('restores nothing upward when the parent chain is already live', () => {
    dispatch('delete_block', { blockId: C })

    const res = dispatch('restore_block', { blockId: C }) as Record<string, unknown>

    expect(liveIds().toSorted()).toEqual([C, GC, GP, P, PAGE, SIB].toSorted())
    expect(res['restored_count']).toBe(2)
  })

  it('undo_op of the delete also walks the chain (reversal apply arm)', () => {
    dispatch('delete_block', { blockId: C })
    const del = dispatch('delete_block', { blockId: GP }) as WithOpsResp
    // Undo the FIRST delete — the reverse of `delete_block` is
    // `RestoreBlock { deleted_at_ref }`, whose apply arm runs both walks.
    const delC = opLog.find((o) => o.op_type === 'delete_block')
    expect(delC).toBeDefined()
    expect(del.op_refs.length).toBeGreaterThan(0)

    dispatch('undo_op', { opRef: { device_id: delC?.device_id, seq: delC?.seq } })

    expect(deletedAt(C)).toBeFalsy()
    expect(deletedAt(GC)).toBeFalsy()
    expect(deletedAt(P)).toBeFalsy()
    expect(deletedAt(GP)).toBeFalsy()
    expect(deletedAt(SIB)).toBeFalsy()
  })

  it('undo_page_group of the delete also walks the chain', () => {
    deleteChildThenAncestors()
    // The C delete stamped newest, so the group is that one alone.
    const [delC] = opLog
    if (delC) delC.created_at = new Date(Date.parse(delC.created_at) + 60_000).toISOString()

    const group = dispatch('undo_page_group', { pageId: PAGE, since: 0, windowMs: 0 })
    expect(group).toHaveLength(1)

    expect(deletedAt(C)).toBeFalsy()
    expect(deletedAt(P)).toBeFalsy()
    expect(deletedAt(GP)).toBeFalsy()
    expect(deletedAt(SIB)).toBeFalsy()
  })

  it('leaves what was deleted on its own below a restored block', () => {
    dispatch('delete_block', { blockId: SIB })
    deleteChildThenAncestors()

    dispatch('restore_block', { blockId: C })

    expect(liveIds().toSorted()).toEqual([C, GC, GP, P, PAGE].toSorted())
  })

  it('ends on a cyclic parent_id chain', () => {
    for (const id of [GP, P, C]) {
      const row = blocks.get(id)
      if (row) row['deleted_at'] = '2020-01-01T00:00:00.000Z#000001'
    }
    const gp = blocks.get(GP)
    if (gp) gp['parent_id'] = P

    restoreCohort(blocks, C)

    expect([C, P, GP].map(deletedAt)).toEqual([null, null, null])
  })
})
