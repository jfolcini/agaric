/**
 * Tauri mock handlers -- block/page history reads and page-level undo/redo.
 *
 * #6529 — the History view's writes and diffs (`revert_ops`,
 * `restore_page_to_op`, `compute_edit_diff`, `compute_block_vs_current_diff`,
 * `compact_op_log_cmd`) refuse here: they answer on the real backend only,
 * where the bridge's specs and the Rust tests pin them. Undo and redo stay, so
 * Ctrl+Z works in `npm run dev`.
 *
 * Shared mutable mock state (`blocks`, `opLog`, `properties`, ...) and
 * cross-domain helpers come from `./shared` / `@/lib/tauri-mock/seed`, the
 * single source every domain module reads and writes -- there is no per-domain
 * copy of any store.
 */

// #3824 — the two history queries page the SAME way every other keyset does
// (`LIMIT ?limit + 1` over a `pagination::Cursor`), so they reuse `list_blocks`'
// paginator rather than growing a second cursor codec free to drift from the
// backend's `Cursor` shape. Same move #4667 made for `get_backlinks`.
import { type SortKey, compareSortKeysDesc, paginateKeyset } from '@/lib/tauri-mock/handlers/blocks'
import {
  type TypedHandlers,
  applyUndoForTarget,
  needsRealBackend,
  pairedRenameOf,
  notFoundRejection,
  ownerSpaceOf,
  pageRequestLimit,
  payloadBlockId,
  resolveUndoTarget,
  reverseOpTypeFor,
  reversePayloadFor,
  sortOpLogNewestFirst,
  validationRejection,
  readActiveSpaceScope,
  withTagPathPartners,
} from '@/lib/tauri-mock/handlers/shared'
import { applyRevertForOp } from '@/lib/tauri-mock/revert'
import {
  allOrNothing,
  attachments,
  type MockOpLogEntry,
  blockTags,
  blocks,
  opLog,
  pageAliases,
  properties,
  pushOp,
} from '@/lib/tauri-mock/seed'

// Mirror `enumerate_undo_group_in_tx`: walk the in-memory `opLog` newest-first,
// filtering out `is_undo` ops (#4868), seed at index `depth`, and take
// consecutive same-device + within-window ops.
//
// The OPS, not a count. `undo_page_group` used to size the group here and then
// issue `groupSize` offset-addressed undos, which is the drift the backend's
// own doc-block names (history.rs): the list is a live `parent_id` walk, so
// reverting a `move_block` that had pulled a block INTO the named page sends it
// back out mid-group, and `depth + i` stops indexing the ops this walk counted.
// The backend enumerates once inside its write transaction for that reason.
function enumerateUndoGroup(
  pageId: string,
  depth: number,
  windowMs: number,
  scope: Set<string>,
): MockOpLogEntry[] {
  // Newest-first ordering on (created_at DESC, seq DESC) — see
  // `sortOpLogNewestFirst` (shared.ts). #5259 — the page's birth ops are
  // outside the row universe, as on the backend.
  const undoableOps = sortOpLogNewestFirst(
    opLog.filter((o) => !o.is_undo && opInPageScope(o, scope) && !isPageBirthOp(o, pageId)),
  )

  // `undoableOps[depth]` is `undefined` for an out-of-range index, which is the
  // only case left: the sole caller refuses a negative depth before calling.
  const seed = undoableOps[depth]
  if (!seed) return []

  const group = [seed]
  let prevTs = new Date(seed.created_at).getTime()
  const device = seed.device_id

  for (let i = depth + 1; i < undoableOps.length && group.length < 1000; i++) {
    const op = undoableOps[i] as (typeof undoableOps)[number]
    const ts = new Date(op.created_at).getTime()
    if (op.device_id !== device) break
    if (Math.abs(prevTs - ts) > windowMs) break
    group.push(op)
    prevTs = ts
  }

  return group
}

/** A REDO op is `is_undo = 0` and so undoable, and undoing it means reversing
 *  the op it re-applied — the hop `resolveUndoTarget` makes for the
 *  ref-addressed path, over the `re_applied` stash `redo_page_op` writes. */
function effectiveUndoTarget(entry: MockOpLogEntry): MockOpLogEntry {
  return (JSON.parse(entry.payload) as { re_applied?: MockOpLogEntry }).re_applied ?? entry
}

/** The sentinel `page_id` that asks `list_page_history` for the WHOLE op log
 *  rather than one page's subtree (`pagination::list_page_history`). */
const GLOBAL_HISTORY_PAGE_ID = '__all__'

/** `agaric_sync::snapshot::DEFAULT_RETENTION_DAYS` — the window
 *  `get_compaction_status_inner` both reports and counts against. */
const DEFAULT_RETENTION_DAYS = 90

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * The `op_log.block_id` COLUMN the backend fills from `OpPayload::block_id()`
 * (migration 0030). The mock has no such column, so it reads the same value
 * back out of the JSON payload — which is where the backend put it.
 *
 * #4868 — the undo and redo arms now stamp a `block_id` of their own,
 * so this returns one for them too. It used to return `null`: their payload
 * only wrapped the target op, and the two branches that require a block id —
 * the per-page scope and `get_block_history` — therefore dropped every undo
 * row the backend lists. The fix was in the write path, which is where it
 * landed; this reader was always right.
 */
function opBlockId(entry: MockOpLogEntry): string | null {
  try {
    const payload = JSON.parse(entry.payload) as Record<string, unknown>
    const id = payloadBlockId(payload)
    return typeof id === 'string' ? id : null
  } catch {
    return null
  }
}

function opPropertyKey(entry: MockOpLogEntry): string | null {
  try {
    const key = (JSON.parse(entry.payload) as Record<string, unknown>)['key']
    return typeof key === 'string' ? key : null
  } catch {
    return null
  }
}

/**
 * #5259 — a page's BIRTH ops are not positional-undo targets: the root's own
 * `create_block` and its first `set_property(space)` (`create_page_in_space`
 * appends both). Mirrors the `NOT (...)` pair on `find_positional_undo_target`
 * (history.rs): page creation pushes no undo entry, so a Ctrl+Z past the page's
 * content fell through to the positional walk and reversed the birth — a trashed
 * root left open, or a page in no space. "First" means no earlier
 * `set_property(space)` on the root in `(created_at, seq)` order, `is_undo` and
 * replicated rows included (#5262: a peer's assignment is the space this device
 * received the page in), exactly as the backend's `prior` probe counts them.
 */
function isPageBirthOp(entry: MockOpLogEntry, pageId: string): boolean {
  if (opBlockId(entry) !== pageId) return false
  if (entry.op_type === 'create_block') return true
  if (entry.op_type !== 'set_property' || opPropertyKey(entry) !== 'space') return false
  return !opLog.some(
    (prior) =>
      prior !== entry &&
      prior.op_type === 'set_property' &&
      opBlockId(prior) === pageId &&
      opPropertyKey(prior) === 'space' &&
      (prior.created_at < entry.created_at ||
        (prior.created_at === entry.created_at && prior.seq < entry.seq)),
  )
}

/**
 * Is this op in the page's scope, the ids {@link pageSubtreeIds} yields?
 *
 * An attachment op carries no `block_id` (`OpPayload::block_id()` answers
 * `None` for both), so the indexed column is NULL and the `block_id IN
 * (page_blocks)` arm can never match one. That is precisely why the backend's
 * queries carry a second disjunct: an `EXISTS` over live `attachments` joining
 * `payload.attachment_id` back to a block in the page (history.rs). Resolving
 * the owning block here is that same probe — without it these ops fall out of
 * EVERY page, and a positional undo silently skips a rename the backend
 * reverses, which is the wrong-target class #4247 closed.
 */
function opInPageScope(entry: MockOpLogEntry, scope: Set<string>): boolean {
  const blockId = opBlockId(entry) ?? attachmentOwnerBlockId(entry)
  return blockId !== null && scope.has(blockId)
}

/**
 * The block a `rename_attachment` op's target hangs off, or `null` when its row
 * is gone — the backend's `EXISTS` over live `attachments` misses a reclaimed
 * row the same way.
 *
 * `delete_attachment` is NOT resolvable here, and the backend does not resolve
 * it this way either: `delete_attachment_inner` hard-DELETEs the row in the
 * transaction that appends the op, so the live-`attachments` probe is false
 * from that instant. Its second disjunct reaches the owner through the paired
 * `add_attachment` op-log row (history.rs, #4247), which the mock now appends
 * (#5057) — so this arm is writable. It stays unwritten because no fixture can
 * drive it: reaching it needs a POSITIONAL undo over a page holding a
 * `delete_attachment` op, and deleting an attachment an op created means naming
 * it, which needs a label convention fixtures do not have (`Cn` names a created
 * block, `On` an appended op, nothing names a created attachment).
 */
function attachmentOwnerBlockId(entry: MockOpLogEntry): string | null {
  if (entry.op_type !== 'rename_attachment') return null
  try {
    const id = (JSON.parse(entry.payload) as Record<string, unknown>)['attachment_id']
    if (typeof id !== 'string') return null
    return (attachments.get(id)?.['block_id'] as string | undefined) ?? null
  } catch {
    return null
  }
}

/** `AND (?N IS NULL OR ol.op_type = ?N)` — both history queries push the FE's
 *  op-type filter into SQL, so a filtered page is a full page of matches. */
function matchesOpType(entry: MockOpLogEntry, opTypeFilter: string | null): boolean {
  return opTypeFilter === null || entry.op_type === opTypeFilter
}

/** The op types whose `op_log.block_id` is their space (#5841). */
const SPACE_KEYED_OP_TYPES: ReadonlySet<string> = new Set([
  'set_property_def',
  'rename_property_key',
  'rename_property_option',
  'rewrite_properties',
])

/**
 * The `__all__` branch's space predicate: the op's block belongs to the
 * requested space, resolved through its owning page (`ownerSpaceOf`).
 *
 * More permissive than the backend in one place — a row whose payload names no
 * block is KEPT, where `ol.block_id IN (…)` drops it. That allowance existed
 * for the mock's block-less undo rows; #4868 gave those a real `block_id`, so
 * what it now covers is only a seeded or synthetic row that genuinely names no
 * block.
 */
function inSpace(entry: MockOpLogEntry, spaceId: string): boolean {
  const blockId = opBlockId(entry)
  if (blockId === null) return true
  // #5841 — a definition op's block is its space, which belongs to no space.
  if (SPACE_KEYED_OP_TYPES.has(entry.op_type)) return blockId === spaceId
  return ownerSpaceOf(blocks.get(blockId) ?? { id: blockId }) === spaceId
}

/** Mirrors the `pb.depth < 100` guard on the `page_blocks` CTE. */
const DESCENDANT_DEPTH_CAP = 100

/**
 * The ids the backend's `page_blocks` recursive CTE yields: the page itself
 * plus every transitive child, tombstones included (the CTE has no `deleted_at`
 * filter — a page's history has to survive its own deletion), bounded at
 * `depth < 100` (AGENTS.md invariant 9).
 *
 * A page id no block carries seeds NOTHING, exactly as `SELECT id FROM blocks
 * WHERE id = ?1` does — so a purged page's ops stop being listed under it
 * rather than being matched by id alone.
 */
function pageSubtreeIds(pageId: string): Set<string> {
  const ids = new Set<string>()
  if (!blocks.has(pageId)) return ids
  ids.add(pageId)
  const all = [...blocks.values()]
  let frontier = new Set<string>([pageId])
  for (let depth = 0; depth < DESCENDANT_DEPTH_CAP && frontier.size > 0; depth++) {
    const next = new Set<string>()
    for (const b of all) {
      const id = b['id'] as string
      if (ids.has(id)) continue
      if (!frontier.has((b['parent_id'] as string | null) ?? '')) continue
      ids.add(id)
      next.add(id)
    }
    frontier = next
  }
  return ids
}

/** The `HistoryEntry` projection both queries `SELECT`, newest-first ordering
 *  left to {@link paginateKeyset}. */
function historyEntries(keep: (entry: MockOpLogEntry) => boolean): Record<string, unknown>[] {
  return opLog.filter(keep).map((o) => ({
    device_id: o.device_id,
    seq: o.seq,
    op_type: o.op_type,
    payload: o.payload,
    created_at: o.created_at,
    // #2481 phase 2: foreign audit ops carry is_replicated=1; the mock
    // op log is local-authored unless a row seeds it otherwise.
    is_replicated: (o as { is_replicated?: boolean }).is_replicated ?? false,
    // The backend's `CASE WHEN origin LIKE 'agent:%'`.
    agent: o.origin?.startsWith('agent:') ? o.origin.slice('agent:'.length) : null,
  }))
}

/** `(created_at, seq, device_id)` — the `ORDER BY` BOTH history listings
 *  share (#4964), read descending through {@link compareSortKeysDesc}.
 *  `list_block_history` used to lead on `seq` alone, which ranks a
 *  multi-device vault by each device's lifetime op count because the op_log
 *  PK is `(device_id, seq)`. */
function historyKey(row: Record<string, unknown>): SortKey {
  return [row['created_at'] as string, row['seq'] as number, row['device_id'] as string]
}

export const historyHandlers = {
  // `ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC LIMIT
  // ?limit + 1` over the `Cursor::for_history_full` `{deleted_at, seq, id}`
  // keyset — the sibling's, verbatim (#4964), where `deleted_at` carries
  // `created_at` and `id` carries `device_id`. Keying on `seq` first, as this
  // did, ranks a multi-device vault by each device's lifetime op count: the
  // op_log PK is `(device_id, seq)`, so `seq` is per-device and a peer paired
  // last week sorts below every op of a long-lived device
  // (`pagination::list_block_history`).
  //
  // #3824 — this used to be an UNCONDITIONAL empty page, waived on the grounds
  // that "browser-mode callers don't currently exercise per-block history", so
  // every argument it takes was ignored and no test could tell a working
  // handler from a broken one.
  //
  // NOT modelled: the backend's `delete_attachment` / `rename_attachment`
  // disjunct, an `EXISTS` over live `attachments` that reaches ops whose
  // `block_id` column is NULL. It is no longer UNREACHABLE — #5057 gave both
  // writers op-log rows — so this is a real gap rather than a branch nothing
  // can enter. `attachmentOwnerBlockId` above is that probe for a RENAME,
  // applied to the positional-undo scope; these two listings want it too, with
  // the pagination arithmetic that entails, so they get it with the fixture
  // that pins them. A DELETE needs the paired-`add_attachment` disjunct
  // instead, which no mock op-log row can serve yet — see that function.
  get_block_history: (args) => {
    const a = (args ?? {}) as Record<string, unknown>
    const blockId = (a['blockId'] as string | undefined) ?? null
    const opTypeFilter = (a['opTypeFilter'] as string | null | undefined) ?? null
    const rows = historyEntries((o) => opBlockId(o) === blockId && matchesOpType(o, opTypeFilter))
    return paginateKeyset(
      rows,
      historyKey,
      pageRequestLimit(a['limit']),
      a['cursor'],
      null,
      ['deleted_at', 'seq'],
      compareSortKeysDesc,
    )
  },

  // `ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC LIMIT
  // ?limit + 1` over the `Cursor::for_history_full` `{deleted_at, seq, id}`
  // keyset — the "composite overload" in which `deleted_at` carries
  // `created_at` and `id` carries `device_id` (`pagination::list_page_history`).
  //
  // #3824 — this used to read NEITHER `pageId` nor `cursor` nor `limit` nor
  // `opTypeFilter`: it answered every request with the whole space-filtered op
  // log under `{ next_cursor: null, has_more: false }`, so per-page history was
  // global history and every page was the first page. The same shape #3870
  // found in `list_blocks` and #4849 in `get_backlinks`.
  //
  // The attachment disjunct is NOT modelled here either, for the reason
  // `get_block_history` above gives.
  list_page_history: (args) => {
    const a = (args ?? {}) as Record<string, unknown>
    const pageId = (a['pageId'] as string | undefined) ?? GLOBAL_HISTORY_PAGE_ID
    const opTypeFilter = (a['opTypeFilter'] as string | null | undefined) ?? null
    const spaceId = readActiveSpaceScope('list_page_history', a)
    // The backend runs exactly one of two branches, and `space_id` belongs to
    // only one of them: a real `page_id` scopes through the recursive
    // `page_blocks` CTE and IGNORES the space (a page is itself space-bound),
    // while `__all__` scopes through `blocks.space_id`.
    const subtree = pageId === GLOBAL_HISTORY_PAGE_ID ? null : pageSubtreeIds(pageId)
    const inScope =
      subtree === null
        ? (o: MockOpLogEntry) => inSpace(o, spaceId)
        : (o: MockOpLogEntry) => {
            const id = opBlockId(o)
            return id !== null && subtree.has(id)
          }
    const rows = historyEntries((o) => inScope(o) && matchesOpType(o, opTypeFilter))
    return paginateKeyset(
      rows,
      historyKey,
      pageRequestLimit(a['limit']),
      a['cursor'],
      null,
      ['deleted_at', 'seq'],
      compareSortKeysDesc,
    )
  },

  // #2190 — batched group-undo. Mirrors `undo_page_group_inner`: enumerate the
  // consecutive same-device, within-window group, then apply the per-op reverse
  // newest-first, returning one UndoResult per reverted op. Shares
  // `applyUndoForTarget` with the ref-addressed path so the reverse effects
  // stay identical to the single-op one.
  undo_page_group: allOrNothing((args) => {
    const a = (args ?? {}) as Record<string, unknown>
    const depth = (a['depth'] as number) ?? 0
    const windowMs = (a['windowMs'] as number) ?? 0
    // #5057 — `undo_page_group_inner` refuses BOTH args' negative sign before
    // it opens its transaction. The mock had neither guard, so a negative
    // depth walked `depth + i` from a negative index and a negative window
    // sized an empty group — both returning success where the backend
    // refuses. Two separate checks because they name different args.
    if (depth < 0) throw validationRejection('depth must be non-negative')
    if (windowMs < 0) throw validationRejection('window_ms must be non-negative')
    // Enumerated ONCE, then reverted by ref: `applyUndoForTarget` addresses the
    // entry itself, so the group survives its own reverts moving a block out of
    // the page's scope. Re-entering `undo_page_op` per iteration did not.
    const pageId = a['pageId'] as string
    const group = enumerateUndoGroup(pageId, depth, windowMs, pageSubtreeIds(pageId))
    // #6755 — a tag's rename and its page's are reverted together.
    return withTagPathPartners(group.map(effectiveUndoTarget)).map(applyUndoForTarget)
  }),

  undo_page_op: (args) => {
    const a = args as Record<string, unknown>
    const undoDepth = (a['undoDepth'] as number) ?? 0

    // Newest-first ordering on (created_at DESC, seq DESC), matching
    // `undo_page_op_inner`'s own `ORDER BY created_at DESC, seq DESC, …`
    // target-selection query (`src-tauri/src/commands/history.rs:1574`) — see
    // `sortOpLogNewestFirst` (shared.ts). `undo_depth` then indexes directly
    // into the sorted (newest-first) array: depth 0 is the newest op.
    // #4868 — `is_undo`, not an op_type prefix. `undo_page_op_inner`'s
    // `AND ol.is_undo = 0` admits a REDO op (`src-tauri/src/commands/history.rs:2401` keeps
    // it `is_undo = 0`, "its effect is forward-equivalent"), so undo-after-redo
    // targets the redo. The prefix filter excluded it and targeted the op
    // BEFORE it instead.
    const pageId = a['pageId'] as string
    const scope = pageSubtreeIds(pageId)
    // #5259 — the page's birth ops are outside the row universe, as on the
    // backend (`find_positional_undo_target`).
    const undoableOps = sortOpLogNewestFirst(
      opLog.filter((o) => !o.is_undo && opInPageScope(o, scope) && !isPageBirthOp(o, pageId)),
    )
    // #5057 — a NEGATIVE depth is Validation, not NotFound. `undo_page_op_inner`
    // checks the sign BEFORE the lookup and returns
    // `AppError::validation("undo_depth must be non-negative")`; folding both
    // into NotFound made an out-of-contract argument look like an empty history.
    if (undoDepth < 0) throw validationRejection('undo_depth must be non-negative')
    // The upper bound sits right beside the sign check in
    // `undo_page_op_inner` and is Validation too, so a depth past it must not
    // fall through to the NotFound an in-range overrun gives.
    if (undoDepth > 1000) throw validationRejection('undo_depth exceeds maximum of 1000')
    // #2463 — mirrors `undo_page_op_inner`'s `NotFound` rejection
    // (`src-tauri/src/commands/history.rs`) when `undo_depth` overruns history.
    if (undoDepth >= undoableOps.length) {
      throw notFoundRejection(`no op found at undo_depth ${undoDepth}`)
    }
    const picked = undoableOps[undoDepth]
    if (!picked) throw notFoundRejection(`no op found at undo_depth ${undoDepth}`)

    // #4868 — a REDO op is undoable, and undoing it reverses the op it
    // re-applied, so the result names the original.
    const target = effectiveUndoTarget(picked)

    // The shared table, not a local default. A `reverseOpType` local defaulted
    // to `edit_block`, so a positional undo of a `set_property` / `add_tag` /
    // `remove_tag` op stamped `edit_block` on the reverse row. Since #4868 that
    // row is one History displays and the #763 op-log digest compares, so the
    // wrong type is now observable rather than inert.
    const reverseOpType = reverseOpTypeFor(target)
    // #4870 — the shared reversal core, not a second per-type chain. This arm
    // owned an if/else covering the five block-row types only, so it stamped a
    // `remove_tag` reverse row while `blockTags` kept the tag, and reversed
    // `restore_block` on the target row alone where the backend cascades the
    // cohort. Two paths with different coverage is what produced that.
    const reversePayload = reversePayloadFor(target)
    applyRevertForOp(target, blocks, { properties, blockTags, attachments, pageAliases })

    // #4868 — the GENUINE reverse op type with `is_undo`, the way the backend
    // appends it, over a genuine reverse payload (#4870) whose `block_id` is
    // what `opBlockId` reads: without one the per-page scope and
    // `get_block_history` drop every undo the backend lists. `reversed` rides
    // along for `redo_page_op`'s lookup.
    const newOp = pushOp(reverseOpType, { ...reversePayload, reversed: target }, true)
    return {
      reversed_op: { device_id: target.device_id, seq: target.seq },
      // #5057 — `UndoResult` declares this field and the FE builds its toast key
      // from it (`undo.op.${snakeToCamel(reversed_op_type)}`), so omitting it
      // silently degraded every browser-mode undo toast to the generic fallback.
      // `applyUndoForTarget` (the ref-addressed path) always set it; these two
      // inline returns are where the two paths had drifted.
      reversed_op_type: target.op_type,
      new_op_ref: { device_id: newOp.device_id, seq: newOp.seq },
      new_op_type: reverseOpType,
      is_redo: false,
    }
  },

  redo_page_op: (args) => {
    const a = args as Record<string, unknown>
    const undoSeq = a['undoSeq'] as number

    // Mirrors `redo_page_op_inner`: the ref identifies the UNDO op that a
    // previous undo appended (the FE stores each undo's `new_op_ref` on its
    // redo stack), and redo re-applies the ORIGINAL op that undo reversed.
    // A ref to a forward (non-undo) op is REJECTED, mirroring the backend's
    // #659 provenance check on `op_log.is_undo` — the same column since #4868,
    // rather than the op_type prefix that used to stand in for it.
    const undoOp: MockOpLogEntry | undefined = opLog.find((o) => o.seq === undoSeq)
    // #2463 — mirrors `redo_page_op_inner`'s two rejections
    // (`src-tauri/src/commands/history.rs`): a missing op_log row is
    // `NotFound`, a non-undo provenance ref is `Validation` (#659).
    if (!undoOp) throw notFoundRejection(`op_log (${a['undoDeviceId'] as string}, ${undoSeq})`)
    if (!undoOp.is_undo) {
      throw validationRejection(
        `redo target (${undoOp.device_id}, ${undoOp.seq}) is a '${undoOp.op_type}' op that was ` +
          'not produced by undo — refusing to reverse a forward op via redo (#659)',
      )
    }
    const originalOp = (JSON.parse(undoOp.payload) as { reversed: MockOpLogEntry }).reversed
    // mock-internal invariant (#2463) — the mock stashes the reversed op
    // inline on its own `undo_*` op_log entry; a missing `reversed` payload
    // means the mock corrupted its own bookkeeping, which has no real-backend
    // counterpart (the backend recomputes the reverse from `op_log` on every
    // call via `reverse::compute_reverse`, it never stores it).
    if (!originalOp) throw new Error('undo op carries no reversed payload')

    const redoOpType = reverseOpTypeFor(undoOp)
    // #4870 — a redo is the REVERSE OF THE UNDO, which is exactly what the
    // backend computes: `redo_page_op` builds `compute_reverse(undo_op)` and
    // runs it through `apply_reverse_in_tx`
    // (`src-tauri/src/commands/history.rs`). Now that the undo row carries a
    // genuine payload rather than a stash, reversing it here says the same
    // thing the per-type chain this replaces spelled out for five op types and
    // stayed silent on for the property and tag ones.
    const redoPayload = reversePayloadFor(undoOp)
    applyRevertForOp(undoOp, blocks, { properties, blockTags, attachments, pageAliases })

    // #4868 — `is_undo = 0`: a redo's effect is forward-equivalent
    // (`src-tauri/src/commands/history.rs:2401`), so it is itself undoable.
    // `re_applied` rides along for `resolveUndoTarget`'s hop back to the
    // original.
    const newOp = pushOp(redoOpType, { ...redoPayload, re_applied: originalOp }, false)
    // #5057 — BOTH identity fields name the UNDO row this call was handed, not
    // the original op it re-applies. `redo_page_op_inner` reads
    // `reversed_op_type` off `undo_row.op_type` and answers `undo_ref`
    // (history.rs:2554, 2605), and `UndoResult`'s own doc says as much: "the
    // original op for undo, the undo-op for redo". Naming the original here
    // made the FE toast say "Redid create" where the backend says "Redid
    // delete" — visible for every op type whose reverse is not itself.
    return {
      reversed_op: { device_id: undoOp.device_id, seq: undoOp.seq },
      reversed_op_type: undoOp.op_type,
      new_op_ref: { device_id: newOp.device_id, seq: newOp.seq },
      new_op_type: redoOpType,
      is_redo: true,
      ...pairedRenameOf(undoOp),
    }
  },

  // #2468 — ref-addressed single undo (`undo_page_op` successor). The FE
  // submits the exact `OpRef` it captured from the mutation's `op_refs`
  // response; validation + reversal live in `resolveUndoTarget` /
  // `applyUndoForTarget` (shared with `undo_ops`), which delegate to the
  // mock op-log's reversal core (`applyRevertForOp`) and enforce the
  // foreign / undo-op / already-reversed reject rules.
  undo_op: allOrNothing((args) => {
    const a = args as Record<string, unknown>
    const opRef = a['opRef'] as { device_id: string; seq: number }
    const target = resolveUndoTarget(opRef)
    // #6755 — its partner goes too; the answer is the named op's.
    const results = withTagPathPartners([target]).map((t) => applyUndoForTarget(t))
    return results.find((r) => {
      const reversed = r['reversed_op'] as { seq: number }
      return reversed.seq === target.seq
    }) as Record<string, unknown>
  }),

  // #2468 — ref-addressed group undo (`undo_page_group` successor) with
  // ATOMIC-ABORT semantics: every ref is validated (same reject rules as
  // `undo_op`, plus duplicate detection) BEFORE any reversal is applied, so a
  // bad ref anywhere in the set reverts nothing. Ops revert newest-first and
  // the results come back newest-first, matching the real command.
  undo_ops: allOrNothing((args) => {
    const a = args as Record<string, unknown>
    const ops = (a['ops'] as Array<{ device_id: string; seq: number }> | undefined) ?? []
    // Backend parity: `undo_ops_inner` returns `Ok(vec![])` for an empty
    // ref-set (mirrors `revert_ops_inner`) — it does NOT reject it.
    if (ops.length === 0) return []
    const seen = new Set<string>()
    for (const ref of ops) {
      const key = `${ref.device_id}:${ref.seq}`
      if (seen.has(key)) {
        throw validationRejection(`duplicate op ref (${ref.device_id}, ${ref.seq})`)
      }
      seen.add(key)
    }
    const newestFirst = [...ops].toSorted((x, y) => y.seq - x.seq)
    // Validate ALL before applying ANY (atomic-abort).
    const targets = newestFirst.map((ref) => resolveUndoTarget(ref))
    // #6755 — a tag's rename and its page's are reverted together.
    return withTagPathPartners(targets).map((target) => applyUndoForTarget(target))
  }),

  // `MIN(op_log.created_at)` in epoch ms, the two things the old expression got
  // wrong: it answered `opLog[0].created_at`, an ISO STRING (the mock's own
  // column type) at the position the first op was PUSHED — and the seed pushes
  // older ops after newer ones (`stampPageLastEdited`), so that is not the
  // minimum. `CompactionStatus.oldest_op_date` is `number | null`, which
  // `CompactionCard` hands to `new Date(...)`.
  //
  // `eligible_ops` is `COUNT(*) WHERE created_at < now() - DEFAULT_RETENTION_DAYS`,
  // the cutoff `get_compaction_status_inner` computes per call. The seed mints
  // ops old enough to clear it — `stampPageLastEdited` writes a real
  // `edit_block` op ≈90 days back for each canonical page — so the hard-coded
  // `0` told `CompactionCard` there was nothing to compact where the backend
  // counts one per stamp.
  get_compaction_status: () => {
    const createdAtMs = opLog.map((op) => new Date(op.created_at).getTime())
    const cutoffMs = Date.now() - DEFAULT_RETENTION_DAYS * MS_PER_DAY
    return {
      total_ops: opLog.length,
      oldest_op_date: createdAtMs.length > 0 ? Math.min(...createdAtMs) : null,
      eligible_ops: createdAtMs.filter((ms) => ms < cutoffMs).length,
      retention_days: DEFAULT_RETENTION_DAYS,
    }
  },

  // #6529 — the History view's writes and diffs answer on the real backend
  // only; see the module doc.
  revert_ops: () => {
    throw needsRealBackend('revert_ops')
  },
  restore_page_to_op: () => {
    throw needsRealBackend('restore_page_to_op')
  },
  compute_edit_diff: () => {
    throw needsRealBackend('compute_edit_diff')
  },
  compute_block_vs_current_diff: () => {
    throw needsRealBackend('compute_block_vs_current_diff')
  },
  compact_op_log_cmd: () => {
    throw needsRealBackend('compact_op_log_cmd')
  },
} satisfies Pick<
  TypedHandlers,
  | 'get_block_history'
  | 'list_page_history'
  | 'undo_page_group'
  | 'revert_ops'
  | 'undo_page_op'
  | 'redo_page_op'
  | 'undo_op'
  | 'undo_ops'
  | 'compute_edit_diff'
  | 'compute_block_vs_current_diff'
  | 'get_compaction_status'
  | 'compact_op_log_cmd'
  | 'restore_page_to_op'
>
