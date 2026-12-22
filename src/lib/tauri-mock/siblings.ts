/**
 * A sibling group's order and dense ranks, for the forward handlers and for
 * `revert.ts`, which the handlers import: a move and its undo rank a group the
 * same way, trashed blocks counted, as the backend's engine does for both.
 */

import { compareUtf8Bytes } from '@/lib/sqlite-collation'

type Blocks = Map<string, Record<string, unknown>>

/**
 * `ORDER BY position ASC, id ASC` over block rows — the sibling order both the
 * backend's dense-rank projection and the engine's `legacy_slot` pair use.
 *
 * The id tiebreak is UTF-8 bytes, the collation both of those apply, where `_`
 * (0x5F) sorts after `X` (0x58). `localeCompare` is an ICU collation and files
 * punctuation first, so it disagrees: `SPACE_PERSONAL` before `SPACEX`, not
 * after. Real ids are ULIDs
 * (`[0-9A-Z]`), where the two coincide, so only the dev seed and hand-written
 * fixtures can tell them apart.
 */
export function comparePositionThenId(
  x: Record<string, unknown>,
  y: Record<string, unknown>,
): number {
  const px = (x['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
  const py = (y['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
  if (px !== py) return px - py
  return compareUtf8Bytes(x['id'] as string, y['id'] as string)
}

/**
 * Assign dense 1-based `position` to every child of `parentId`, in
 * their current sort order, so the mock mirrors the backend's dense-rank
 * semantics (`position ASC, id ASC`, no gaps, no collisions).
 *
 * A soft-deleted child is INCLUDED and keeps its slot, because that is
 * what `reproject_dense_positions` does — its own test says so: "assigns dense
 * 1-based ranks for the whole ordered sibling group ... including a
 * soft-deleted tombstone that keeps its slot". Filtering tombstones out
 * here did not merely drift from the backend, it produced DUPLICATE positions:
 * create → delete → create left the tombstone at 1 (never renumbered) and gave
 * the new block 1 as well. Found by the differential-fuzz lane, which is the
 * first thing to exercise a delete followed by a create — no committed fixture
 * did.
 */
export function renumberSiblingsIn(blocks: Blocks, parentId: string | null): void {
  const siblings = [...blocks.values()].filter((b) => (b['parent_id'] ?? null) === parentId)
  siblings.sort(comparePositionThenId)
  siblings.forEach((b, i) => {
    b['position'] = i + 1
  })
}

/**
 * Place `blockId` at the 0-based `slot` among `parentId`'s OTHER
 * children, then renumber the whole group to dense 1-based positions. `slot`
 * is clamped to `[0, otherCount]`; a value >= otherCount (e.g.
 * `Number.MAX_SAFE_INTEGER` for "append") lands the block last.
 *
 * "other children" includes SOFT-DELETED ones, because the backend
 * ranks the whole sibling group and a tombstone keeps its slot. Counting
 * only live siblings made the slot mean something different on each side:
 * create at index 0 → delete → create at index 1 put the new block at position
 * 1 in the mock (slot 1 clamped to 0, the tombstone being invisible) and at
 * position 2 in the backend (the tombstone still occupying slot 0). Found by
 * the differential-fuzz lane; `append_create_undo.json` pins a create after a
 * delete.
 */
export function insertAtSlotIn(
  blocks: Blocks,
  parentId: string | null,
  blockId: string,
  slot: number,
): void {
  const moved = blocks.get(blockId)
  if (!moved) return
  const others = [...blocks.values()].filter(
    (b) => (b['parent_id'] ?? null) === parentId && b['id'] !== blockId,
  )
  others.sort(comparePositionThenId)
  // `slot` is a LIVE-sibling slot, and resolving it is a SEPARATE question from
  // how the group is then densified. The backend's `LoroEngine::live_tree_slot`
  // walks the whole ordered group — tombstones included — and stops at
  // the tree index where this block becomes the `slot`-th LIVE child; only the
  // densification below ranks tombstones. Resolving the slot against the
  // tombstone-inclusive list instead places the block one slot early for every
  // tombstone ordered before the drop point, which is both a `position`
  // divergence and a wrong live ORDER.
  let liveSeen = 0
  let treeIndex = others.length
  for (let i = 0; i < others.length; i += 1) {
    if (liveSeen === slot) {
      treeIndex = i
      break
    }
    if (others[i]?.['deleted_at'] == null) liveSeen += 1
  }
  // Pre-rank the OTHER siblings 1..N, then give the moved block a fractional
  // key that sits just before the sibling now at `treeIndex`. `renumberSiblingsIn`
  // then collapses everything — tombstones included — back to dense integers.
  others.forEach((b, i) => {
    b['position'] = i + 1
  })
  moved['position'] = treeIndex + 0.5
  renumberSiblingsIn(blocks, parentId)
}
