/**
 * Tauri mock — per-op-type revert helper, the reversal core behind undo and
 * redo.
 *
 * The branching over `op_type` lives here as a single switch statement that
 * delegates to a small per-case helper, so the public function stays under
 * oxlint's `eslint/complexity` threshold.
 *
 * Keep behaviour identical to the real backend's reverse logic — this mock is
 * only used in browser/E2E preview, but tests rely on the produced side
 * effects matching what the real undo commands produce.
 */

import type { AppError } from '@/lib/bindings'
import { nameKey } from '@/lib/name-tokens'
import { foldAsciiUppercase } from '@/lib/sqlite-collation'
import { deleteCohort, nextCohortMarker, restoreCohort } from '@/lib/tauri-mock/cohort'
import {
  indexLinks,
  linkedTargets,
  ownerSpaceOf,
  relinkRestored,
} from '@/lib/tauri-mock/link-index'
import { pageNameHolder, pageNameRefusal, rejectTakenPageNames } from '@/lib/tauri-mock/page-names'
import {
  forwardPropertyKey,
  listField,
  revertPropertyKeyOp,
  rowOf,
} from '@/lib/tauri-mock/property-keys'
import { fitToDeclaredType } from '@/lib/tauri-mock/property-type-change'
import { type MockOpLogEntry, opLog, spacePropertyDefs } from '@/lib/tauri-mock/seed'

type BlockRow = Record<string, unknown>
type Blocks = Map<string, BlockRow>
type Properties = Map<string, Map<string, Record<string, unknown>>>
type BlockTags = Map<string, Set<string>>

/** `PropertyValueFields` (`agaric-store/src/op.rs`) read off `p`, a missing slot null. */
export function valueFieldsOf(p: Record<string, unknown>): Record<string, unknown> {
  return {
    value_text: p['value_text'] ?? null,
    value_num: p['value_num'] ?? null,
    value_date: p['value_date'] ?? null,
    value_ref: p['value_ref'] ?? null,
    value_bool: p['value_bool'] ?? null,
    ...listField(p),
  }
}

/**
 * Write `blockId`'s space as the backend's projection writes it, over the whole
 * page group: `UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?`.
 */
export function setPageGroupSpace(blocks: Blocks, blockId: string, spaceId: string | null): void {
  for (const b of blocks.values()) {
    if (b['id'] === blockId || b['page_id'] === blockId) b['space_id'] = spaceId
  }
}

/** Whether a recorded `prior` held a value, as `PropertyValueFields::into_held` reads it. */
export function priorIsHeld(prior: Record<string, unknown>): boolean {
  return Object.values(prior).some((v) => v != null)
}

/**
 * #958 — assign dense 1-based `position` to every LIVE child of `parentId`, in
 * `position ASC, id ASC` order: reverting a move must collapse the moved block
 * AND the sibling group it rejoins back to dense ranks, otherwise the restored
 * raw `old_position` collides with the sibling now occupying that slot and the
 * `position ASC, id ASC` load ordering breaks (order/depth fails to revert in
 * place — #958).
 *
 * #4669 — this looks like a twin of `renumberSiblings` in
 * `handlers/shared.ts`, which ranks tombstones too, and it deliberately is not.
 * They mirror two DIFFERENT backend paths, and the backend disagrees with
 * itself here on purpose:
 *
 *   * forward apply (`handlers/shared.ts`) → `reproject_dense_positions`, which
 *     ranks the whole ordered group, tombstone included (#419).
 *   * reverse apply (here) → `apply_reverse_in_tx`'s MoveBlock arm, whose
 *     target group is `WHERE parent_id IS ? AND deleted_at IS NULL`, densified
 *     by `reproject_live_sibling_group` — "tombstoned siblings are excluded:
 *     they are not part of the live order a user sees"
 *     (`src-tauri/src/commands/history.rs`).
 *
 * So a tombstone keeps its stale position across an undo and a live sibling may
 * legitimately share it. Aligning this with its apparent twin is a divergence,
 * not a fix.
 */
function renumberSiblingsIn(blocks: Blocks, parentId: string | null): void {
  const siblings = [...blocks.values()].filter(
    (b) => ((b['parent_id'] as string | null) ?? null) === parentId && !b['deleted_at'],
  )
  siblings.sort((x, y) => {
    const px = (x['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
    const py = (y['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
    if (px !== py) return px - py
    return (x['id'] as string).localeCompare(y['id'] as string)
  })
  siblings.forEach((b, i) => {
    b['position'] = i + 1
  })
}

/**
 * #957/#4669 — the `refreshDescendantPageIds` walk, over the caller-supplied
 * `blocks` map. A moved subtree's descendants must carry the restored page
 * root, exactly as on the forward path.
 */
function refreshDescendantPageIdsIn(blocks: Blocks, rootBlockId: string): void {
  const root = blocks.get(rootBlockId)
  if (!root) return
  const newPageId = (root['page_id'] as string | null) ?? null
  const queue = [rootBlockId]
  const seen = new Set<string>([rootBlockId])
  while (queue.length > 0) {
    const parent = queue.shift()
    if (parent == null) break
    for (const child of blocks.values()) {
      if (((child['parent_id'] as string | null) ?? null) !== parent) continue
      const id = child['id'] as string
      if (seen.has(id)) continue
      seen.add(id)
      child['page_id'] = newPageId
      queue.push(id)
    }
  }
}

/**
 * #958 — place `blockId` at the 0-based `slot` among `parentId`'s OTHER live
 * children, then collapse the whole group to dense 1-based positions. Mirrors
 * `insertAtSlotAndRenumber` in `handlers.ts`. Restoring a move's raw
 * `old_position` directly collides with the sibling now in that slot; giving
 * the moved block a fractional key that sorts JUST before the slot's current
 * occupant, then renumbering, lands it back at the intended rank.
 */
function insertAtSlotIn(
  blocks: Blocks,
  parentId: string | null,
  blockId: string,
  slot: number,
): void {
  const moved = blocks.get(blockId)
  if (!moved) return
  // #4669: live-only, for the reason on `renumberSiblingsIn` above — the
  // reverse-apply path clamps the slot to the LIVE group's length.
  const others = [...blocks.values()].filter(
    (b) =>
      ((b['parent_id'] as string | null) ?? null) === parentId &&
      !b['deleted_at'] &&
      b['id'] !== blockId,
  )
  others.sort((x, y) => {
    const px = (x['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
    const py = (y['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
    if (px !== py) return px - py
    return (x['id'] as string).localeCompare(y['id'] as string)
  })
  const clamped = Math.max(0, Math.min(slot, others.length))
  others.forEach((b, i) => {
    b['position'] = i + 1
  })
  moved['position'] = clamped + 0.5
  renumberSiblingsIn(blocks, parentId)
}

/**
 * Optional auxiliary state for reverting op types that touch `properties` or
 * `block_tags` instead of fields on the block row itself. Callers without
 * access to these maps can omit the parameter; the corresponding op types
 * will silently no-op (which matches the documented "unknown op types are
 * silent no-ops" contract for any caller that doesn't wire the maps in).
 */
export interface RevertState {
  properties?: Properties
  blockTags?: BlockTags
  /** #5057 — the attachments map, for the three attachment reverses. */
  attachments?: Map<string, Record<string, unknown>>
  /** #5387 — the page aliases map, for the two alias reverses. */
  pageAliases?: Map<string, string[]>
}

// ---------------------------------------------------------------------------
// Block-row reverts (mutate fields on the block row directly)
// ---------------------------------------------------------------------------

function revertBlockRowField(
  opType: string,
  payload: Record<string, unknown>,
  b: BlockRow,
  blocks: Blocks,
): boolean {
  switch (opType) {
    case 'edit_block': {
      const fromText = (payload['from_text'] as string | null) ?? null
      rejectTakenName(blocks, b, fromText)
      const linked = linkedTargets(b)
      b['content'] = fromText
      indexLinks(b, linked)
      return true
    }
    // A key the row holds as a column, set or deleted with the `prior` the
    // backend records (#6014): the column takes that value back.
    case 'set_property':
    case 'delete_property': {
      const prior = payload['prior'] as Record<string, unknown> | undefined
      const key = payload['key'] as string
      if (prior === undefined || !Object.hasOwn(b, key)) return false
      b[key] = prior['value_text'] ?? prior['value_date'] ?? null
      return true
    }
    // NOTE: `move_block` is intentionally handled in `applyRevertForOp`
    // (it needs the whole `blocks` map to renumber both sibling groups) and
    // is therefore NOT a case here. See the #958 fix.
    //
    // NOTE: the three SOFT-DELETE lifecycle reverts — `create_block`,
    // `delete_block` and `restore_block` — are likewise handled in
    // `applyRevertForOp`: every one of them is a COHORT operation on the
    // backend and needs the whole `blocks` map to walk the subtree. See the
    // #3331 fix and `revertLifecycleCohort` below.
    case 'set_priority': {
      b['priority'] = (payload['from_level'] as string | null) ?? null
      return true
    }
    case 'set_due_date': {
      b['due_date'] = (payload['from_date'] as string | null) ?? null
      return true
    }
    case 'set_scheduled_date': {
      b['scheduled_date'] = (payload['from_date'] as string | null) ?? null
      return true
    }
    default: {
      return false
    }
  }
}

// ---------------------------------------------------------------------------
// Property map reverts (mutate `properties` map)
// ---------------------------------------------------------------------------

function revertPropertyMap(
  opType: string,
  payload: Record<string, unknown>,
  blockId: string,
  properties: Properties,
  b: Record<string, unknown> | undefined,
  blocks: Blocks,
): boolean {
  if (opType !== 'set_property' && opType !== 'delete_property') return false

  const key = payload['key'] as string
  const fromValue = payload['from_value'] as Record<string, unknown> | null | undefined

  // #6099 — the revert of a move is a move, refused as the move is when its
  // name is taken where it lands. A trashed block holds no name.
  if (key === 'space' && b && !b['deleted_at']) {
    const lands = (fromValue?.['value_ref'] as string | null | undefined) ?? null
    rejectTakenNames(blocks, b, lands)
  }

  // #5057 — `space` is the `blocks.space_id` column, not a property row. The
  // four other column-backed keys ride dedicated op types that
  // `revertBlockRowField` restores; `space` rides the generic one.
  if (key === 'space') {
    if (b && (opType === 'set_property' || fromValue != null)) {
      const spaceId = (fromValue?.['value_ref'] as string | null | undefined) ?? null
      setPageGroupSpace(blocks, blockId, spaceId)
    }
    return true
  }

  if (fromValue == null) {
    // set_property's prior state: the property did not exist → remove the new
    // entry. delete_property's: nothing to re-add.
    if (opType === 'set_property') properties.get(blockId)?.delete(key)
    return true
  }
  // The prior typed value, under the key's type now (#5841 S3).
  const restored = fitToDeclaredType(blockId, key, fromValue)
  if (!properties.has(blockId)) properties.set(blockId, new Map())
  properties.get(blockId)?.set(key, rowOf(key, restored))
  return true
}

// ---------------------------------------------------------------------------
// Tag set reverts (mutate `blockTags` map)
// ---------------------------------------------------------------------------

function revertTagSet(
  opType: string,
  payload: Record<string, unknown>,
  blockId: string,
  blockTags: BlockTags,
): boolean {
  if (opType !== 'add_tag' && opType !== 'remove_tag') return false

  const tagId = payload['tag_id'] as string

  if (opType === 'add_tag') {
    blockTags.get(blockId)?.delete(tagId)
    return true
  }

  // remove_tag: re-add the tag.
  if (!blockTags.has(blockId)) blockTags.set(blockId, new Set())
  blockTags.get(blockId)?.add(tagId)
  return true
}

// ---------------------------------------------------------------------------
// Page alias reverts (mutate the `pageAliases` map)
// ---------------------------------------------------------------------------

/**
 * #5387 — `add_page_alias` and `remove_page_alias` reverse into each other
 * (`reverse/alias_ops.rs`). The apply arms in `apply_reverse_in_tx` refuse a
 * page that is no longer live, and a re-add of an alias another page holds now.
 * Any other op type is left alone.
 */
function revertPageAlias(
  opType: string,
  payload: Record<string, unknown>,
  blocks: Blocks,
  state: RevertState,
): void {
  const pageAliases = state.pageAliases
  if ((opType !== 'add_page_alias' && opType !== 'remove_page_alias') || !pageAliases) return
  const pageId = payload['page_id'] as string
  const alias = payload['alias'] as string
  const page = blocks.get(pageId)
  if (!page || page['block_type'] !== 'page' || page['deleted_at']) {
    throw Object.assign(new Error('page not found'), {
      kind: 'not_found',
      message: 'page not found',
    }) as Error & AppError
  }
  const folded = foldAsciiUppercase(alias)
  const others = (pageAliases.get(pageId) ?? []).filter((h) => foldAsciiUppercase(h) !== folded)
  if (opType === 'add_page_alias') {
    pageAliases.set(pageId, others)
    return
  }
  const spaceId = ownerSpaceOf(page)
  const heldElsewhere = [...pageAliases].some(
    ([owner, held]) => owner !== pageId && held.some((h) => foldAsciiUppercase(h) === folded),
  )
  // #6278 — or another live page of the space holds it as a title or alias.
  if (heldElsewhere || (spaceId !== null && pageNameHolder(alias, spaceId, pageId))) {
    const message = `alias '${alias}' is already used by another page`
    throw Object.assign(new Error(message), {
      kind: 'validation',
      code: 'DuplicatePageAlias',
      message,
    }) as Error & AppError
  }
  pageAliases.set(pageId, [...others, alias])
}

/**
 * #5841 — put the definition a `set_property_def` op replaced back: its
 * `prior`, or no definition when it had none. A row that survives keeps its
 * `created_at`, as the backend's upsert does.
 */
function revertPropertyDef(opType: string, payload: Record<string, unknown>): void {
  if (opType !== 'set_property_def') return
  const defs = spacePropertyDefs(payload['space_id'] as string)
  const key = payload['key'] as string
  const prior = payload['prior'] as { value_type: string; options: string | null } | null
  if (prior === null) {
    defs.delete(key)
    return
  }
  const createdAt = defs.get(key)?.['created_at'] ?? new Date().toISOString()
  defs.set(key, { key, ...prior, created_at: createdAt })
}

// ---------------------------------------------------------------------------
// Soft-delete lifecycle reverts (whole-cohort walks over the `blocks` map)
// ---------------------------------------------------------------------------

/**
 * #3331 — reverse a soft-delete lifecycle op the way the backend does: as a
 * COHORT operation, not a single-row edit.
 *
 * `src-tauri/agaric-engine/src/reverse/block_ops.rs` reverses these three op types into
 * exactly two payloads, and both apply arms
 * (`src-tauri/src/commands/history.rs`, `OpPayload::DeleteBlock` /
 * `OpPayload::RestoreBlock`) walk a whole subtree:
 *
 *   * `delete_block`  → `RestoreBlock { deleted_at_ref: record.created_at }`,
 *                       applied over `DescendantWalkFilter::Cohort(ref)`.
 *   * `create_block`  → `DeleteBlock`, applied over
 *                       `DescendantWalkFilter::Active`.
 *   * `restore_block` → `DeleteBlock`, same active cascade.
 *
 * Before this fix all three cleared/stamped `deleted_at` on the target row
 * alone. Because the forward `delete_block` handler emits ONE op for the whole
 * cascade (matching the backend's single-op cascade), there were no
 * per-descendant ops for a caller's revert loop to walk either — so undoing a
 * subtree delete left every child stranded in Trash under a live parent, and
 * every spec written against that flow pinned the wrong post-condition.
 *
 * Returns `true` when `opType` was a lifecycle op (handled, cohort walked or
 * legitimately empty), `false` to let the caller fall through.
 */
function revertLifecycleCohort(
  opType: string,
  blocks: Blocks,
  blockId: string,
  payload: Record<string, unknown>,
): boolean {
  switch (opType) {
    case 'delete_block': {
      if (payload['stamped_nothing'] !== true) restoreRefusingTakenNames(blocks, blockId)
      return true
    }
    // Undo-of-create and undo-of-restore are the same backend payload
    // (`DeleteBlock`) and therefore the same active-subtree cascade. The marker
    // is minted, not `Date.now()`-stamped, so two reversals in the same
    // millisecond cannot share a cohort and restore each other's rows.
    case 'create_block':
    case 'restore_block': {
      deleteCohort(blocks, blockId, nextCohortMarker())
      return true
    }
    default: {
      return false
    }
  }
}

/**
 * #6051 — refuse a revert that would name page or tag `b` `name` in `spaceId`
 * (its own space unless a move's revert takes it elsewhere) while another live
 * page or tag there holds that name under `nameKey`, a page's by title or alias
 * (#6278), as a rename is refused. Mock twin of `reject_duplicate_name`
 * (`src-tauri/src/commands/blocks/crud.rs`).
 */
function rejectTakenName(
  blocks: Blocks,
  b: BlockRow,
  name: string | null,
  spaceId: string | null = (b['space_id'] as string | null | undefined) ?? null,
): void {
  const kind = b['block_type']
  if ((kind !== 'page' && kind !== 'tag') || spaceId === null || name === null) return
  if (kind === 'page') {
    const holder = pageNameHolder(name, spaceId, b['id'] as string)
    if (holder) throw pageNameRefusal(holder, name)
    return
  }
  const taken = [...blocks.values()].some(
    (other) =>
      other !== b &&
      other['block_type'] === 'tag' &&
      !other['deleted_at'] &&
      other['space_id'] === spaceId &&
      typeof other['content'] === 'string' &&
      nameKey(other['content']) === nameKey(name),
  )
  if (!taken) return
  const message = `a tag named '${name}' already exists in this space`
  throw Object.assign(new Error(message), {
    kind: 'validation' as const,
    code: 'DuplicatePageTitle' as const,
    message,
  })
}

/**
 * {@link rejectTakenName} for `b` the revert of a move or a delete brings into
 * `spaceId`, and for each alias a page brings with it: the per-block check of
 * `reject_taken_names`.
 */
function rejectTakenNames(
  blocks: Blocks,
  b: BlockRow,
  spaceId: string | null = (b['space_id'] as string | null | undefined) ?? null,
): void {
  if (b['block_type'] === 'page' && spaceId !== null) {
    rejectTakenPageNames(b, spaceId)
    return
  }
  rejectTakenName(blocks, b, (b['content'] as string | null | undefined) ?? null, spaceId)
}

/**
 * Undo a delete, refusing it whole when a page or tag it revives finds its
 * name taken: the backend checks after the restore's writes and rolls them
 * back, so the mock restores, checks, and puts every `deleted_at` back.
 */
function restoreRefusingTakenNames(blocks: Blocks, blockId: string): void {
  const deletedBefore = new Map([...blocks].map(([id, b]) => [id, b['deleted_at']]))
  restoreCohort(blocks, blockId)
  const restored = [...blocks.keys()].filter(
    (id) => deletedBefore.get(id) && !blocks.get(id)?.['deleted_at'],
  )
  try {
    for (const id of restored) rejectTakenNames(blocks, blocks.get(id) as Record<string, unknown>)
  } catch (err) {
    for (const [id, deletedAt] of deletedBefore) {
      const b = blocks.get(id)
      if (b && b['deleted_at'] !== deletedAt) b['deleted_at'] = deletedAt
    }
    throw err
  }
  relinkRestored(restored)
}

/**
 * Mirrors `AppError::NonReversible` (#2463 kind-parity rule). Spelled out here
 * rather than built from `appErrorRejection`, which lives in
 * `handlers/shared.ts` — that module imports this one.
 */
function nonReversibleRejection(opType: string): Error & AppError {
  const message = `Non-reversible operation: ${opType} cannot be undone`
  return Object.assign(new Error(message), { kind: 'non_reversible' as const, message })
}

/**
 * The `AddAttachmentPayload` that undoes a `delete_attachment`, as
 * `reverse_delete_attachment` (agaric-engine `reverse/attachment_ops.rs`)
 * builds it: the immutable half (`block_id`, `mime_type`, `size_bytes`) from
 * the original `add_attachment` op, and `fs_path` / `filename` adopted from the
 * DELETE payload, which captured them live — the two fields a repoint or a
 * rename can have moved since the add.
 *
 * #5057 — the op row (`reversePayloadFor`, `handlers/shared.ts`) and the
 * attachment row ({@link revertDeleteAttachment}) are rebuilt from the same two
 * sources, so they read them once, here: the adoption living twice is the drift
 * `adopt_delete_time_state` exists to prevent on the Rust side. It sits in this
 * module because `handlers/shared.ts` already imports it.
 *
 * No original `add_attachment` op means there is nothing to rebuild from and
 * the backend answers `NonReversible`. Both callers compute the reverse BEFORE
 * applying it, so the refusal leaves state untouched. A seeded attachment is
 * exactly that case: `addMockAttachment` (`seed.ts`) sets the row with no op.
 */
export function reconstructAddAttachment(
  deletePayload: Record<string, unknown>,
): Record<string, unknown> {
  const attachmentId = deletePayload['attachment_id'] as string
  const original = opLog.find(
    (o) =>
      o.op_type === 'add_attachment' &&
      (JSON.parse(o.payload) as Record<string, unknown>)['attachment_id'] === attachmentId,
  )
  if (!original) throw nonReversibleRejection('delete_attachment')
  const add = JSON.parse(original.payload) as Record<string, unknown>
  return {
    attachment_id: attachmentId,
    block_id: add['block_id'],
    mime_type: add['mime_type'],
    filename: deletePayload['filename'] ?? add['filename'],
    size_bytes: add['size_bytes'],
    fs_path: deletePayload['fs_path'] ?? add['fs_path'],
  }
}

/** Put back the row a `delete_attachment` took away, from the payload
 *  {@link reconstructAddAttachment} reconstructs. */
function revertDeleteAttachment(payload: Record<string, unknown>, state: RevertState): void {
  const add = reconstructAddAttachment(payload)
  state.attachments?.set(add['attachment_id'] as string, {
    id: add['attachment_id'],
    block_id: add['block_id'],
    mime_type: add['mime_type'],
    filename: add['filename'],
    size_bytes: add['size_bytes'],
    fs_path: add['fs_path'],
    created_at: Date.now(),
    content_hash: null,
  })
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * The reverses of ops that carry no `block_id`, handled before the block-row
 * lookup in {@link applyRevertForOp}: the three attachment reverses (#5057,
 * agaric-engine `reverse/attachment_ops.rs`), and a rename or a merge, which
 * names its space (#5841 S2).
 */
const BLOCKLESS_REVERTS: Partial<
  Record<
    string,
    (payload: Record<string, unknown>, state: RevertState, target: MockOpLogEntry) => void
  >
> = {
  rename_attachment: (payload, state) => {
    const row = state.attachments?.get(payload['attachment_id'] as string)
    if (row) row['filename'] = payload['old_filename']
  },
  // The BYTES stay: a real `delete_attachment` leaves them for the GC pass
  // (#1993), and so must the synthetic one this mints.
  add_attachment: (payload, state) => {
    state.attachments?.delete(payload['attachment_id'] as string)
  },
  delete_attachment: revertDeleteAttachment,
  rename_property_key: (payload, _state, target) => {
    revertPropertyKeyOp(target, payload)
  },
  rename_property_option: (payload, _state, target) => {
    revertPropertyKeyOp(target, payload)
  },
  rewrite_properties: (payload, _state, target) => {
    revertPropertyKeyOp(target, payload)
  },
}

/**
 * #5841 S2 — a value's undo lands under the key the value lives under now, and
 * (S4) as its option is named now.
 */
function forwardValueKey(target: MockOpLogEntry, payload: Record<string, unknown>): void {
  if (target.op_type !== 'set_property' && target.op_type !== 'delete_property') return
  const blockId = payload['block_id'] as string
  const from = payload['from_value'] as Record<string, unknown> | null | undefined
  const fromText = (from?.['value_text'] as string | null | undefined) ?? null
  const { key, valueText } = forwardPropertyKey(target, blockId, payload['key'] as string, fromText)
  payload['key'] = key
  if (from != null) payload['from_value'] = { ...from, value_text: valueText }
}

/**
 * Apply the inverse of `target` to the in-memory mock state, mutating the
 * matching row(s) in place. Unknown op types are silent no-ops; an op on a
 * block with no row (purged) is refused as `non_reversible`.
 *
 * For block-row-level reverts (create / delete / edit / move / restore /
 * task-property setters) only `blocks` is required. For property and tag
 * reverts (set_property / delete_property / add_tag / remove_tag) the
 * caller must also pass `state.properties` and/or `state.blockTags`.
 */
export function applyRevertForOp(
  target: MockOpLogEntry,
  blocks: Blocks,
  state: RevertState = {},
): void {
  const payload = JSON.parse(target.payload) as Record<string, unknown>

  // #7388 — a purged block's row never comes back, so its ops are refused as
  // `compute_reverses_newest_first` refuses them. A definition op names its
  // space and an attachment rename or delete only its attachment, so they pass.
  const targetId = (payload['block_id'] ?? payload['page_id']) as string | undefined
  if (targetId !== undefined && !blocks.has(targetId)) throw nonReversibleRejection(target.op_type)

  const revertBlockless = BLOCKLESS_REVERTS[target.op_type]
  if (revertBlockless) {
    revertBlockless(payload, state, target)
    return
  }

  const blockId = payload['block_id'] as string
  forwardValueKey(target, payload)

  const b = blocks.get(blockId)

  // #958 — move reverts need the whole `blocks` map to renumber sibling groups
  // (see `renumberSiblingsIn`). Restore the old parent + raw old position, then
  // collapse both the source and destination groups back to dense ranks so the
  // `position ASC, id ASC` load order reverts in place (no reopen needed).
  if (target.op_type === 'move_block') {
    if (b) {
      const curParentId = (b['parent_id'] as string | null) ?? null
      const oldParentId = (payload['old_parent_id'] as string | null) ?? null
      // `old_position` is a 1-based dense rank → 0-based slot is `- 1`.
      const oldSlot = ((payload['old_position'] as number) ?? 1) - 1
      b['parent_id'] = oldParentId
      // #4669 — restore `page_id` from the restored parent, and re-stamp the
      // subtree. The backend's reverse-apply MoveBlock arm calls
      // `rederive_page_and_space_ids` for exactly this
      // (`src-tauri/src/commands/history.rs`). Without it a
      // reverted cross-parent move leaves the block parented correctly but
      // still carrying the OLD page's `page_id`, so `load_page_subtree` — which
      // keys on `page_id` — cannot see it: the block vanishes from the page it
      // was just restored to.
      const oldParent = oldParentId == null ? undefined : blocks.get(oldParentId)
      b['page_id'] =
        oldParent == null
          ? null
          : oldParent['block_type'] === 'page'
            ? (oldParent['id'] as string)
            : ((oldParent['page_id'] as string | null) ?? null)
      refreshDescendantPageIdsIn(blocks, blockId)
      insertAtSlotIn(blocks, oldParentId, blockId, oldSlot)
      if (curParentId !== oldParentId) renumberSiblingsIn(blocks, curParentId)
    }
    return
  }

  // #3331 — soft-delete lifecycle reverts are cohort walks over the whole
  // `blocks` map, so they run BEFORE (and independently of) the single-row
  // helper. They deliberately do not require `b`: the walks resolve the seed
  // themselves and no-op on a missing row, exactly as before.
  if (revertLifecycleCohort(target.op_type, blocks, blockId, payload)) return

  if (b && revertBlockRowField(target.op_type, payload, b, blocks)) return

  // Property and tag reverts: silent no-op if the relevant aux map wasn't
  // wired in by the caller.
  if (
    state.properties &&
    revertPropertyMap(target.op_type, payload, blockId, state.properties, b, blocks)
  ) {
    return
  }
  if (state.blockTags && revertTagSet(target.op_type, payload, blockId, state.blockTags)) {
    return
  }
  // An alias op names its page as `page_id`, a definition op its space as
  // `space_id`, so every block-keyed arm above passed them by.
  revertPageAlias(target.op_type, payload, blocks, state)
  revertPropertyDef(target.op_type, payload)
}
