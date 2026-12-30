/**
 * Tauri mock handlers -- block/page history reads and page-level undo/redo.
 *
 * The History view's writes and diffs (`revert_ops`,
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

// The two history queries page the SAME way every other keyset does
// (`LIMIT ?limit + 1` over a `pagination::Cursor`), so they reuse `list_blocks`'
// paginator rather than growing a second cursor codec free to drift from the
// backend's `Cursor` shape, as `get_backlinks` does.
import { type SortKey, compareSortKeysDesc, paginateKeyset } from '@/lib/tauri-mock/handlers/blocks'
import {
  type TypedHandlers,
  applyUndoForTarget,
  needsRealBackend,
  notFoundRejection,
  ownerSpaceOf,
  pageRequestLimit,
  payloadBlockId,
  payloadPropertyKey,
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
import { MAX_REVERT_OPS } from '@/lib/tauri-mock/space-move'

// Mirror `enumerate_undo_group_in_tx`: walk the in-memory `opLog` newest-first,
// filtering out `is_undo` ops, ops already reversed and ops older than `since`, and take
// the newest with the consecutive same-device + within-window ops below it.
//
// The OPS, not a count: `groupSize` offset-addressed undos would drift, as the
// backend's own doc-block says (history.rs). The list is a live `parent_id`
// walk, so reverting a `move_block` that had pulled a block INTO the named page
// sends it back out mid-group, and an offset stops indexing the ops this walk
// counted. The backend enumerates once inside its write transaction for that
// reason.
function enumerateUndoGroup(
  pageId: string,
  since: number,
  windowMs: number,
  scope: Set<string>,
): MockOpLogEntry[] {
  // Newest-first ordering on (created_at DESC, seq DESC) — see
  // `sortOpLogNewestFirst` (shared.ts). The page's birth ops are
  // outside the row universe, as on the backend.
  const undoableOps = sortOpLogNewestFirst(
    opLog.filter(
      (o) =>
        !o.is_undo &&
        // The backend's `origin` allow-list: housekeeping ops are not the person's.
        (o.origin === undefined || o.origin === 'user' || o.origin.startsWith('agent:')) &&
        new Date(o.created_at).getTime() >= since &&
        !wasReversed(o) &&
        opInPageScope(o, scope) &&
        !isPageBirthOp(o, pageId) &&
        !isTidiedBlankLineOp(o, since),
    ),
  )

  const seed = undoableOps[0]
  if (!seed) return []

  const group = [seed]
  let prevTs = new Date(seed.created_at).getTime()
  const device = seed.device_id

  for (let i = 1; i < undoableOps.length && group.length < MAX_REVERT_OPS; i++) {
    const op = undoableOps[i] as (typeof undoableOps)[number]
    const ts = new Date(op.created_at).getTime()
    if (op.device_id !== device) break
    if (Math.abs(prevTs - ts) > windowMs) break
    group.push(op)
    prevTs = ts
  }

  return group
}

/** The parent a move or a create names. */
interface MockParents {
  new_parent_id?: string | null
  parent_id?: string | null
}

/** The create or the delete of a blank line come and gone, as `enumerate_undo_group_in_tx` leaves out. */
function isTidiedBlankLineOp(entry: MockOpLogEntry, since: number): boolean {
  const comesOrGoes = (o: MockOpLogEntry) =>
    o.op_type === 'create_block' || o.op_type === 'delete_block'
  if (!comesOrGoes(entry)) return false
  const id = opBlockId(entry)
  const block = id === null ? undefined : blocks.get(id)
  return (
    block?.['deleted_at'] != null &&
    block['block_type'] === 'content' &&
    ((block['content'] as string | null) ?? '').trim() === '' &&
    ![...blocks.values()].some((child) => child['parent_id'] === id) &&
    !opLog.some((o) => {
      const recent = new Date(o.created_at).getTime() >= since
      if (opBlockId(o) === id) return !recent || !comesOrGoes(o)
      const { new_parent_id: to, parent_id: under } = JSON.parse(o.payload) as MockParents
      return recent && (to ?? under) === id
    })
  )
}

/**
 * Whether an undo ever reversed `entry`. An op undone and redone stays out of
 * the group walk: its redo stands in for it. Every undo's stash names the
 * original op, a redo's undo too, so only one after `entry` counts.
 */
function wasReversed(entry: MockOpLogEntry): boolean {
  const original = effectiveUndoTarget(entry)
  const isOriginal = (o: MockOpLogEntry | undefined) =>
    o?.device_id === original.device_id && o.seq === original.seq
  return opLog.some(
    (o) =>
      o.seq > entry.seq &&
      o.is_undo &&
      isOriginal((JSON.parse(o.payload) as { reversed?: MockOpLogEntry }).reversed),
  )
}

/** A REDO op is `is_undo = 0` and so undoable, and undoing it means reversing
 *  the op it re-applied — the hop `resolveUndoTarget` makes for the
 *  ref-addressed path, over the `re_applied` stash `redo_page_op` writes. */
function effectiveUndoTarget(entry: MockOpLogEntry): MockOpLogEntry {
  return (JSON.parse(entry.payload) as { re_applied?: MockOpLogEntry }).re_applied ?? entry
}

/** `refuse_taking_a_shown_file` over a step's results. */
function refusingShownFiles<R extends Record<string, unknown>>(results: R[]): R[] {
  for (const { new_op_ref } of results) {
    const op = opLog.find((o) => o.seq === (new_op_ref as { seq: number }).seq)
    if (op?.op_type !== 'delete_attachment') continue
    const { attachment_id: id } = JSON.parse(op.payload) as { attachment_id: string }
    for (const [blockId, block] of blocks) {
      if (block['deleted_at']) continue
      if (((block['content'] as string | null) ?? '').includes(`attachment:${id}`)) {
        throw validationRejection(`the file this would delete is shown in block '${blockId}'`)
      }
    }
  }
  return results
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
 * The undo and redo arms stamp a `block_id` of their own, so this returns one
 * for them too, and the per-page scope and `get_block_history` keep every undo
 * row the backend lists.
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

function opString(entry: MockOpLogEntry, field: 'key' | 'space_id'): string | null {
  try {
    const value = (JSON.parse(entry.payload) as Record<string, unknown>)[field]
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

/** Whether the op put its block in a space: a create in one, or a move. */
function putsInSpace(entry: MockOpLogEntry): boolean {
  return (
    opString(entry, 'space_id') !== null ||
    (entry.op_type === 'set_property' && opString(entry, 'key') === 'space')
  )
}

/**
 * A page's BIRTH ops are not positional-undo targets: the root's own
 * `create_block` and, when that named no space, its first `set_property(space)`.
 * Mirrors the `NOT (...)` pair on `enumerate_undo_group_in_tx`
 * (history.rs): page creation pushes no undo entry, so a Ctrl+Z past the page's
 * content fell through to the positional walk and reversed the birth — a trashed
 * root left open. "First" means no earlier op that put
 * the root in a space in `(created_at, seq)` order, `is_undo` and
 * replicated rows included (a peer's assignment is the space this device
 * received the page in), exactly as the backend's `prior` probe counts them.
 */
function isPageBirthOp(entry: MockOpLogEntry, pageId: string): boolean {
  if (opBlockId(entry) !== pageId) return false
  if (entry.op_type === 'create_block') return true
  if (!putsInSpace(entry)) return false
  return !opLog.some(
    (prior) =>
      prior !== entry &&
      opBlockId(prior) === pageId &&
      putsInSpace(prior) &&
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
 * reverses.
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
 * `add_attachment` op-log row (history.rs), which the mock now appends
 * — so this arm is writable. It stays unwritten because no fixture can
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

/** The op types whose `op_log.block_id` is their space. */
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
 * block is KEPT, where `ol.block_id IN (…)` drops it. That covers only a seeded
 * or synthetic row that genuinely names no block.
 */
function inSpace(entry: MockOpLogEntry, spaceId: string): boolean {
  const blockId = opBlockId(entry)
  if (blockId === null) return true
  // A definition op's block is its space, which belongs to no space.
  if (SPACE_KEYED_OP_TYPES.has(entry.op_type)) return blockId === spaceId
  const block = blocks.get(blockId)
  if (block !== undefined) return ownerSpaceOf(block) === spaceId
  // A block with no row was purged: its ops are listed in every space
  // unless a purge records another one for it, as its root or a descendant.
  return !opLog.some((o) => {
    if (o.op_type !== 'purge_block') return false
    const purge = JSON.parse(o.payload) as {
      block_id: string
      space_id?: string
      descendants?: string[]
    }
    if (purge.space_id === undefined || purge.space_id === spaceId) return false
    return purge.block_id === blockId || (purge.descendants ?? []).includes(blockId)
  })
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

/**
 * The backend's `purged_blocks` CTE: the blocks a purge records with
 * this page, its root and the `descendants` purged with it. They have no row
 * for {@link pageSubtreeIds} to walk to. History only: the undo group keeps to
 * the live subtree, as `enumerate_undo_group_in_tx` does.
 */
function purgedFromPageIds(pageId: string): Set<string> {
  const ids = new Set<string>()
  for (const o of opLog) {
    if (o.op_type !== 'purge_block') continue
    const purge = JSON.parse(o.payload) as {
      block_id: string
      page_id?: string
      descendants?: string[]
    }
    if (purge.page_id !== pageId) continue
    ids.add(purge.block_id)
    for (const id of purge.descendants ?? []) ids.add(id)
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
    // The op log's own stamps are ISO strings; the backend sends epoch milliseconds.
    created_at: Date.parse(o.created_at),
    // Foreign audit ops carry is_replicated=1; the mock
    // op log is local-authored unless a row seeds it otherwise.
    is_replicated: (o as { is_replicated?: boolean }).is_replicated ?? false,
    is_undo: o.is_undo,
    // The backend's `CASE WHEN origin LIKE 'agent:%'`.
    agent: o.origin?.startsWith('agent:') ? o.origin.slice('agent:'.length) : null,
  }))
}

/** `(created_at, seq, device_id)` — the `ORDER BY` BOTH history listings
 *  share, read descending through {@link compareSortKeysDesc}. Leading on
 *  `seq` alone would rank a multi-device vault by each device's lifetime op
 *  count, because the op_log PK is `(device_id, seq)`. */
function historyKey(row: Record<string, unknown>): SortKey {
  return [row['created_at'] as number, row['seq'] as number, row['device_id'] as string]
}

export const historyHandlers = {
  // `ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC LIMIT
  // ?limit + 1` over the `Cursor::for_history_full` `{deleted_at, seq, id}`
  // keyset — the sibling's, verbatim, where `deleted_at` carries
  // `created_at` and `id` carries `device_id`. Keying on `seq` first would rank
  // a multi-device vault by each device's lifetime op count: the
  // op_log PK is `(device_id, seq)`, so `seq` is per-device and a peer paired
  // last week sorts below every op of a long-lived device
  // (`pagination::list_block_history`).
  //
  // NOT modelled: the backend's `delete_attachment` / `rename_attachment`
  // disjunct, an `EXISTS` over live `attachments` that reaches ops whose
  // `block_id` column is NULL. Both writers append op-log rows, so this is a
  // real gap rather than a branch nothing can enter. `attachmentOwnerBlockId`
  // above is that probe for a RENAME, applied to the positional-undo scope; these
  // two listings want it too, with the pagination arithmetic that entails, so
  // they get it with the fixture that pins them. A DELETE needs the
  // paired-`add_attachment` disjunct instead, which no mock op-log row can serve
  // yet — see that function.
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
    const subtree =
      pageId === GLOBAL_HISTORY_PAGE_ID
        ? null
        : new Set([...pageSubtreeIds(pageId), ...purgedFromPageIds(pageId)])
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

  // Batched group-undo. Mirrors `undo_page_group_inner`: enumerate the
  // consecutive same-device, within-window group, then apply the per-op reverse
  // newest-first, returning one UndoResult per reverted op. Shares
  // `applyUndoForTarget` with the ref-addressed path so the reverse effects
  // stay identical to the single-op one.
  undo_page_group: allOrNothing((args) => {
    const a = (args ?? {}) as Record<string, unknown>
    const since = a['since'] as number
    const windowMs = (a['windowMs'] as number) ?? 0
    // As `undo_page_group_inner` refuses it, before it opens its transaction.
    if (windowMs < 0) throw validationRejection('window_ms must be non-negative')
    // Enumerated ONCE, then reverted by ref: `applyUndoForTarget` addresses the
    // entry itself, so the group survives its own reverts moving a block out of
    // the page's scope.
    const pageId = a['pageId'] as string
    const group = enumerateUndoGroup(pageId, since, windowMs, pageSubtreeIds(pageId))
    // A tag's rename and its page's are reverted together.
    return refusingShownFiles(
      withTagPathPartners(group.map(effectiveUndoTarget)).map(applyUndoForTarget),
    )
  }),

  redo_page_op: allOrNothing((args) => {
    const a = args as Record<string, unknown>
    const undoSeq = a['undoSeq'] as number

    // Mirrors `redo_page_op_inner`: the ref identifies the UNDO op that a
    // previous undo appended (the FE stores each undo's `new_op_ref` on its
    // redo stack), and redo re-applies the ORIGINAL op that undo reversed.
    // A ref to a forward (non-undo) op is REJECTED, mirroring the backend's
    // provenance check on `op_log.is_undo`.
    const undoOp: MockOpLogEntry | undefined = opLog.find((o) => o.seq === undoSeq)
    // Mirrors `redo_page_op_inner`'s two rejections
    // (`src-tauri/src/commands/history.rs`): a missing op_log row is
    // `NotFound`, a non-undo provenance ref is `Validation`.
    if (!undoOp) throw notFoundRejection(`op_log (${a['undoDeviceId'] as string}, ${undoSeq})`)
    if (!undoOp.is_undo) {
      throw validationRejection(
        `redo target (${undoOp.device_id}, ${undoOp.seq}) is a '${undoOp.op_type}' op that was ` +
          'not produced by undo — refusing to reverse a forward op via redo (#659)',
      )
    }
    const originalOp = (JSON.parse(undoOp.payload) as { reversed: MockOpLogEntry }).reversed
    // mock-internal invariant — the mock stashes the reversed op
    // inline on its own `undo_*` op_log entry; a missing `reversed` payload
    // means the mock corrupted its own bookkeeping, which has no real-backend
    // counterpart (the backend recomputes the reverse from `op_log` on every
    // call via `reverse::compute_reverse`, it never stores it).
    if (!originalOp) throw new Error('undo op carries no reversed payload')

    const redoOpType = reverseOpTypeFor(undoOp)
    // A redo is the REVERSE OF THE UNDO, which is exactly what the
    // backend computes: `redo_page_op` builds `compute_reverse(undo_op)` and
    // runs it through `apply_reverse_in_tx`
    // (`src-tauri/src/commands/history.rs`), which covers every op type the
    // undo row can carry.
    const redoPayload = reversePayloadFor(undoOp)
    applyRevertForOp(undoOp, blocks, { properties, blockTags, attachments, pageAliases })

    // `is_undo = 0`: a redo's effect is forward-equivalent
    // (`src-tauri/src/commands/history.rs`), so it is itself undoable.
    // `re_applied` rides along for `resolveUndoTarget`'s hop back to the
    // original.
    const newOp = pushOp(redoOpType, { ...redoPayload, re_applied: originalOp }, false)
    refusingShownFiles([{ new_op_ref: newOp }])
    // BOTH identity fields name the UNDO row this call was handed, not the
    // original op it re-applies: `redo_page_op_inner` reads `reversed_op_type`
    // off `undo_row.op_type` and answers `undo_ref`, and `UndoResult`'s own doc
    // says "the original op for undo, the undo-op for redo".
    return {
      reversed_op: { device_id: undoOp.device_id, seq: undoOp.seq },
      reversed_op_type: undoOp.op_type,
      block_id: payloadBlockId(redoPayload) ?? null,
      property_key: payloadPropertyKey(redoOpType, redoPayload),
      new_op_ref: { device_id: newOp.device_id, seq: newOp.seq },
      new_op_type: redoOpType,
      is_redo: true,
    }
  }),

  // Ref-addressed single undo. The FE submits the exact `OpRef` it
  // captured from the mutation's `op_refs` response; validation + reversal
  // live in `resolveUndoTarget` / `applyUndoForTarget` (shared with
  // `undo_ops`), which delegate to the mock op-log's reversal core
  // (`applyRevertForOp`) and enforce the foreign / undo-op / already-reversed
  // reject rules.
  undo_op: allOrNothing((args) => {
    const a = args as Record<string, unknown>
    const opRef = a['opRef'] as { device_id: string; seq: number }
    const target = resolveUndoTarget(opRef)
    // Its partner goes too; the answer is the named op's.
    const results = refusingShownFiles(
      withTagPathPartners([target]).map((t) => applyUndoForTarget(t)),
    )
    return results.find((r) => {
      const reversed = r['reversed_op'] as { seq: number }
      return reversed.seq === target.seq
    }) as Record<string, unknown>
  }),

  // Ref-addressed group undo (`undo_page_group` successor) with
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
    // A tag's rename and its page's are reverted together.
    return refusingShownFiles(
      withTagPathPartners(targets).map((target) => applyUndoForTarget(target)),
    )
  }),

  // `MIN(op_log.created_at)` in epoch ms. Not `opLog[0].created_at`: that is an
  // ISO STRING (the mock's own column type), and the seed pushes older ops after
  // newer ones (`stampPageLastEdited`), so the first pushed op is not the
  // minimum. `CompactionStatus.oldest_op_date` is `number | null`, which
  // `CompactionCard` hands to `new Date(...)`.
  //
  // `eligible_ops` is `COUNT(*) WHERE created_at < now() - DEFAULT_RETENTION_DAYS`,
  // the cutoff `get_compaction_status_inner` computes per call. The seed mints
  // ops old enough to clear it — `stampPageLastEdited` writes a real
  // `edit_block` op ≈90 days back for each canonical page, and the backend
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

  // The History view's writes and diffs answer on the real backend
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
  | 'redo_page_op'
  | 'undo_op'
  | 'undo_ops'
  | 'compute_edit_diff'
  | 'compute_block_vs_current_diff'
  | 'get_compaction_status'
  | 'compact_op_log_cmd'
  | 'restore_page_to_op'
>
