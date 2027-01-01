/**
 * Tauri mock handlers -- Block CRUD, listing, move/restore/purge.
 *
 * Split out of the former monolithic `handlers.ts`. Every handler
 * body below is UNCHANGED from the original -- only relocated. Shared
 * mutable mock state (`blocks`, `opLog`, `properties`, ...) and cross-domain
 * helpers come from `./shared` / `@/lib/tauri-mock/seed`, the single source
 * every domain module reads and writes -- there is no per-domain copy of any
 * store.
 */

import { readPastedText } from '@/editor/source-buffer-document'
import { base64UrlToUtf8, isBase64UrlNoPad, utf8ToBase64Url } from '@/lib/base64url'
import type {
  AppError,
  MovedBlocks,
  MovedToSpace,
  PasteInput,
  PasteSplice,
  WithOps,
} from '@/lib/bindings'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { INLINE_PROPERTY_RESERVED_KEYS } from '@/lib/inline-property-parse'
import { LIST_STYLE_KEY } from '@/lib/list-style'
import { nameKey, tagOfPageTitle, tagPageTitle } from '@/lib/name-tokens'
import { compareUtf8Bytes } from '@/lib/sqlite-collation'
import type { TodoState } from '@/lib/task-states'
import { TASK_STATE_TO_MARKER } from '@/lib/task-states'
import { rebasedOnto } from '@/lib/tauri-mock/edit-rebase'
import { attachmentsOf } from '@/lib/tauri-mock/handlers/attachments'
import {
  type TypedHandlers,
  appErrorRejection,
  appendSlot,
  assertValidDateFormat,
  assertValidReservedPropertyValue,
  comparePositionThenId,
  createPageInSpace,
  definitionSpaceOf,
  deleteCohort,
  findLivePageByTitle,
  indexLinks,
  insertAtSlotAndRenumber,
  invalidOperationRejection,
  isLiveSpace,
  linkedTargets,
  nextCohortMarker,
  notFoundRejection,
  ownerSpaceOf,
  pageRequestLimit,
  refreshDescendantPageIds,
  rejectCrossSpaceTokens,
  rejectNonSpaceHolder,
  relinkRestored,
  reservedTagPageTitle,
  renumberSiblings,
  restoreCohort,
  storedPropertyFields,
  validationRejection,
  readActiveSpaceScope,
  taskLineOf,
} from '@/lib/tauri-mock/handlers/shared'
import { resolveInboundNames } from '@/lib/tauri-mock/names'
import {
  isSavedViewPage,
  pageNameHolder,
  pageNameRefusal,
  rejectTakenPageNames,
} from '@/lib/tauri-mock/page-names'
import { listField } from '@/lib/tauri-mock/property-keys'
import { setPageGroupSpace } from '@/lib/tauri-mock/revert'
import {
  type MockOpLogEntry,
  allOrNothing,
  attachmentBytes,
  attachments,
  blockDrafts,
  blockTagRefs,
  blockTags,
  blocks,
  fakeId,
  keptLinkKinds,
  opLog,
  pageAliases,
  properties,
  propertyDefs,
  pushOp,
  todayDate,
  unresolvedLinks,
} from '@/lib/tauri-mock/seed'
import {
  dropAcknowledgedLosses,
  spaceMoveLossValues,
  spaceMoveLosses,
} from '@/lib/tauri-mock/space-move'
import { MAX_BLOCK_DEPTH } from '@/lib/tree-utils'

// Depth at which the backend refuses to purge a subtree. The recursive
// purge CTE (`descendants_cte_purge!()`) caps at `depth < 100`, and
// `cascade_depth_saturated` flags `MAX(depth) >= 99` as the (conservative)
// saturation boundary — a subtree whose deepest descendant sits at depth ≥ 99
// would truncate at the cap and strand rows past depth 100. `purge_block_inner`
// turns that into a hard `validation` error (the op/materializer path instead
// extends the set to a fixpoint, so this guard is command-path only, mirrored on
// the mock's single-root `purge_block` handler).
const PURGE_DEPTH_SATURATION = 99

/**
 * Physically erase a resolved purge cohort (a set of block ids) plus
 * EVERY satellite row the backend removes for that subtree. Mirrors the union of
 * the backend's explicit cascade list (`agaric-engine`
 * `purge_block_sql_cascade`) and FK `ON DELETE CASCADE`s
 * (`purge_subtree_tables` + migrations 0034/0061):
 *   - `blocks`
 *   - `block_properties`: a purged block's rows, and a surviving block's
 *     `value_ref` row naming a purged one
 *   - `block_tags`: `block_id IN cohort OR tag_id IN cohort` — a purged block
 *     USED AS a tag on a surviving block leaves a dangling ref that FK-cascades.
 *   - `block_tag_refs`: `source_id IN cohort OR tag_id IN cohort` — both FK
 *     columns CASCADE.
 *   - `attachments` + their raw bytes — `attachments` is keyed by
 *     attachment_id, so `attachments.delete(blockId)` would be a silent
 *     no-op that leaks every row and its bytes; delete rows whose `block_id`
 *     is in the cohort instead.
 *   - `page_aliases` (page_id side).
 *   - `block_drafts` (block_id side, migration 0038; the backend pins it in
 *     `hard_delete_block_cascades_to_block_drafts`).
 */
/**
 * Every block a purge physically destroys, seeded from one or more roots, plus
 * the deepest level the walk reached so the caller can apply the depth-cap
 * refusal. No `deleted_at` filter: purge erases the whole subtree regardless of
 * tombstone state, mirroring the backend's `descendants_cte_purge!()`.
 */
function collectPurgeCohort(rootIds: readonly string[]): {
  cohort: string[]
  maxDepth: number
} {
  const cohort: string[] = []
  const seen = new Set<string>()
  let maxDepth = 0
  const stack: Array<{ id: string; depth: number }> = rootIds.map((id) => ({ id, depth: 0 }))
  while (stack.length > 0) {
    const node = stack.pop()
    if (node == null) break
    const { id, depth } = node
    if (seen.has(id)) continue
    seen.add(id)
    if (!blocks.has(id)) continue
    cohort.push(id)
    if (depth > maxDepth) maxDepth = depth
    for (const child of blocks.values()) {
      if (child['parent_id'] === id && !seen.has(child['id'] as string)) {
        stack.push({ id: child['id'] as string, depth: depth + 1 })
      }
    }
  }
  return { cohort, maxDepth }
}

/**
 * A `purge_block` payload, as `purge_op_payload` builds it before the rows go:
 * the root, its space, the blocks purged with it in id order, and the page the
 * root sat on. History places the purged blocks' ops by it. A
 * field with nothing to say is omitted, as the backend omits it: a purged page
 * sat on no page but itself.
 */
function purgePayload(rootId: string): Record<string, unknown> {
  const payload: Record<string, unknown> = { block_id: rootId }
  const root = blocks.get(rootId)
  const spaceId = root === undefined ? null : ownerSpaceOf(root)
  if (spaceId !== null) payload['space_id'] = spaceId
  const descendants = collectPurgeCohort([rootId])
    .cohort.filter((id) => id !== rootId)
    .toSorted(compareUtf8Bytes)
  if (descendants.length > 0) payload['descendants'] = descendants
  const pageId = root?.['page_id'] ?? null
  if (pageId !== null && pageId !== rootId) payload['page_id'] = pageId
  return payload
}

/**
 * Delete the cohort and its satellite rows, then hand over, as
 * `hand_over_attachments` does after the cascade (crud.rs). Call it after the
 * `purge_block` ops are pushed: the hand-over's ops follow them in the log.
 */
function purgeCohortAndSatellites(cohort: Iterable<string>): void {
  const ids = cohort instanceof Set ? cohort : new Set(cohort)
  // The groups the purge leaves a gap in, ranked densely again below, as
  // `rank_purged_groups` does: a parent, or null for the top level.
  const parents = new Set<string | null>()
  for (const id of ids) {
    const parentId = (blocks.get(id)?.['parent_id'] ?? null) as string | null
    if (parentId === null || !ids.has(parentId)) parents.add(parentId)
  }
  for (const id of ids) {
    blocks.delete(id)
    properties.delete(id)
    blockTags.delete(id)
    blockTagRefs.delete(id)
    unresolvedLinks.delete(id)
    keptLinkKinds.delete(id)
    pageAliases.delete(id)
    blockDrafts.delete(id)
    // A purged space's property definitions go with it.
    propertyDefs.delete(id)
  }
  // tag_id side: a purged block used AS a tag on a SURVIVING block leaves a
  // dangling association/reference the backend FK-cascades. Sweep every set.
  for (const tagSet of blockTags.values()) {
    for (const id of ids) tagSet.delete(id)
  }
  for (const rows of properties.values()) {
    for (const [key, row] of rows) {
      if (ids.has(row['value_ref'] as string)) rows.delete(key)
    }
  }
  for (const refSet of blockTagRefs.values()) {
    for (const id of ids) refSet.delete(id)
  }
  for (const parentId of parents) renumberSiblings(parentId)
  handOverAttachments(ids)
}

/**
 * The attachments of purged blocks, keyed by attachment id. One that a live
 * block's text still names (`attachment:<id>`) goes to the lowest such block
 * under the same id, by a housekeeping `add_attachment`, as `attachment_heirs`
 * chooses it (block_cleanup.rs); the rest go with their bytes.
 */
function handOverAttachments(purged: Set<string>): void {
  const heirOf = new Map<string, string>()
  const live = [...blocks.values()].filter((b) => !b['deleted_at'])
  for (const block of live.toSorted((a, b) =>
    compareUtf8Bytes(a['id'] as string, b['id'] as string),
  )) {
    const named = ((block['content'] as string | null) ?? '').split('attachment:').slice(1)
    for (const rest of named) {
      const id = /^[0-9A-Za-z]*/.exec(rest)?.[0] ?? ''
      if (!heirOf.has(id)) heirOf.set(id, block['id'] as string)
    }
  }
  for (const [attId, row] of attachments.entries()) {
    if (!purged.has(row['block_id'] as string)) continue
    const heir = heirOf.get(attId)
    if (heir === undefined) {
      attachments.delete(attId)
      attachmentBytes.delete(attId)
      continue
    }
    attachments.set(attId, { ...row, block_id: heir, created_at: Date.now() })
    pushOp('add_attachment', {
      attachment_id: attId,
      block_id: heir,
      mime_type: row['mime_type'],
      filename: row['filename'],
      size_bytes: row['size_bytes'],
      fs_path: row['fs_path'],
    }).origin = 'housekeeping'
  }
}

// ---------------------------------------------------------------------------
// `list_blocks` pagination (a keyset PER DISPATCH BRANCH)
// ---------------------------------------------------------------------------
//
// `list_blocks_inner` (`commands/blocks/queries.rs`) is an if/else CHAIN, not a
// conjunction of filters: it picks exactly ONE pagination helper and each helper
// brings its own `ORDER BY`, hence its own keyset:
//
//   dateRange (start+end) → `pagination::list_agenda_range` → `ac.date ASC, b.id ASC`
//   date                  → `pagination::list_agenda`       → `b.id ASC`
//   tagId                 → `pagination::list_by_tag`       → `bt.block_id ASC`
//   blockType             → `pagination::list_by_type`      → `id ASC`
//   else (parentId)       → `pagination::list_children`     → `COALESCE(position, ?N) ASC, id ASC`
//
// The `(position, id)` keyset therefore belongs to the parentId branch ALONE.
// Applying it to the other three would resume a page from a key the backend
// never ordered on, so the same `next_cursor` chain lands the two stacks on
// DIFFERENT pages — a divergence the fixtures below (`…_pagination`,
// `…_pagination_by_type`) are shaped to catch.
//
// The mock mirrors the CHAIN as well as the orders: a request carrying two
// exclusive filters resolves to the higher-precedence one and the other is
// ignored, exactly as the backend's `else if` would — see the handler's note on
// the conflicting-filter validation the mock does NOT yet implement.

/**
 * Position substituted for a NULL `position`, mirroring the backend's
 * `NULL_POSITION_SENTINEL` (`i64::MAX`). Both the `ORDER BY` and the keyset
 * comparison wrap `position` in `COALESCE(position, ?sentinel)`, so a genuine
 * NULL sorts LAST at a fixed key rather than being mis-ordered or dropped
 * across a page boundary. `Number.MAX_SAFE_INTEGER` stands in for `i64::MAX`:
 * the sentinel is never compared against the backend's (each stack pages with
 * its OWN opaque cursor), only against other mock positions, and no mock
 * position comes near it.
 *
 * Still true with the cursor SHAPE cross-stack-comparable: the
 * shape records which slots a cursor populates, never the values in them. A
 * sentinel-valued `position` slot is present on both stacks; that the two
 * sentinels are different integers is exactly the kind of incomparable value a
 * byte-level cursor assertion would have false-reddened on.
 */
const NULL_POSITION_SENTINEL = Number.MAX_SAFE_INTEGER

/** Backend `DEFAULT_PAGE_SIZE` — the limit `PageRequest::new(_, None)` falls to. */
const DEFAULT_PAGE_SIZE = 50

/** Backend cap for `list_blocks_inner`, which REJECTS a limit outside `[1, 100]`. */
const LIST_BLOCKS_MAX_LIMIT = 100

/** `COALESCE(position, ?sentinel)` for one block row. */
function keysetPosition(row: Record<string, unknown>): number {
  const pos = row['position'] as number | null | undefined
  return pos ?? NULL_POSITION_SENTINEL
}

/**
 * One row's sort key: its `ORDER BY` columns, in `ORDER BY` order, ending with
 * the id tiebreak. A branch's key function IS its `ORDER BY` clause — writing
 * them as tuples is what lets one comparator, one cursor encoding and one
 * paginator serve all five branches without any of them silently inheriting
 * another's order.
 *
 * Every branch's key ends in `id` because every backend `ORDER BY` here does:
 * a keyset page over a non-total order can duplicate or skip a row across the
 * boundary, so the tiebreak is what makes the cursor sound rather than tidy.
 *
 * A `null` component is a SQL `NULL` that sorts LAST — the grouped-backlink
 * `page_title` of a titleless page (`cmp_group`'s `Some < None`).
 */
export type SortKey = readonly (string | number | null)[]

/** Lexicographic compare of two {@link SortKey}s, component by component. Each
 *  position holds the same column on both sides, so the types line up. Strings
 *  compare as SQLite's `BINARY` collation does, by UTF-8 bytes: the
 *  backend's `cmp_group` is a Rust `str` compare, and JS `<` ranks an astral
 *  title BEFORE a `U+E000`-`U+FFFF` one where the bytes rank it after. */
function compareSortKeys(x: SortKey, y: SortKey): number {
  const width = Math.max(x.length, y.length)
  for (let i = 0; i < width; i++) {
    const a = x[i]
    const b = y[i]
    if (a === undefined) return b === undefined ? 0 : -1
    if (b === undefined) return 1
    if (a === null || b === null) {
      if (a === b) continue
      return a === null ? 1 : -1
    }
    if (a === b) continue
    if (typeof a === 'number' && typeof b === 'number') return a - b
    return compareUtf8Bytes(String(a), String(b))
  }
  return 0
}

/**
 * Whether a block holds anything: the Trash lists one that does not only when
 * asked to, and an import asks about no page of only such blocks. Mirrors the
 * condition `pagination::list_trash`, `count_trash_inner` and
 * `list_import_merges_inner` share.
 */
export function holdsSomething(b: Record<string, unknown>): boolean {
  const id = b['id'] as string
  return (
    ((b['content'] as string | null) ?? '').trim() !== '' ||
    ['todo_state', 'priority', 'due_date', 'scheduled_date'].some((key) => b[key] != null) ||
    [...blocks.values()].some((child) => child['parent_id'] === id) ||
    [...attachments.values()].some((file) => file['block_id'] === id) ||
    (properties.get(id)?.size ?? 0) > 0 ||
    (blockTags.get(id)?.size ?? 0) > 0
  )
}

/**
 * A row of the Trash: deleted itself, not along with its parent. Mirrors the
 * condition `pagination::list_trash` and `count_trash_inner` share.
 */
function isTrashRoot(b: Record<string, unknown>): boolean {
  if (!b['deleted_at']) return false
  const parent = b['parent_id'] == null ? null : blocks.get(b['parent_id'] as string)
  return parent == null || parent['deleted_at'] !== b['deleted_at']
}

/** The blocks deleted along with `row`, below it. */
function deletedWith(row: Record<string, unknown>): Record<string, unknown>[] {
  const children = [...blocks.values()].filter(
    (b) => b['parent_id'] === row['id'] && b['deleted_at'] === row['deleted_at'],
  )
  return children.concat(children.flatMap(deletedWith))
}

/** What `search_trash` adds to a row it finds; `null` where neither it nor what went with it matches. */
function trashMatch(row: Record<string, unknown>, query: string): { inside: string | null } | null {
  const words = query.split(/\s+/)
  const lineWithQuery = (b: Record<string, unknown>): string | undefined => {
    const text = (b['content'] as string | null) ?? ''
    const hasAll = (part: string) => words.every((word) => matchesSearchFolded(part, word))
    if (!hasAll(text)) return undefined
    const lines = text.split('\n')
    return (
      lines.find(hasAll) ??
      lines.find((line) => words.some((word) => matchesSearchFolded(line, word)))
    )
  }
  if (lineWithQuery(row) !== undefined) return { inside: null }
  const below = deletedWith(row).toSorted((x, y) => compareSortKeys(idKey(x), idKey(y)))
  const inside = below.map(lineWithQuery).find((line) => line !== undefined)
  return inside === undefined ? null : { inside }
}

/** `ORDER BY deleted_at DESC, id ASC` — `list_trash` (`pagination::list_trash`). */
function compareTrashKeys(x: SortKey, y: SortKey): number {
  const lead = compareSortKeys(x.slice(0, 1), y.slice(0, 1))
  return lead === 0 ? compareSortKeys(x.slice(1), y.slice(1)) : -lead
}

/**
 * Every component descending — the op-log history keyset both
 * `list_page_history` and `list_block_history` share
 * (`ORDER BY created_at DESC, seq DESC, device_id DESC`,
 * `agaric-store/src/pagination/history.rs`). Unlike {@link compareTrashKeys},
 * whose id tiebreak stays ASCending, these reverse the WHOLE tuple, which is
 * what makes the backend's `created_at < ?` / `seq < ?` / `device_id < ?`
 * OR-chain the same predicate as `compare(key, cursorKey) > 0` here.
 */
export function compareSortKeysDesc(x: SortKey, y: SortKey): number {
  return -compareSortKeys(x, y)
}

/** `ORDER BY COALESCE(position, ?sentinel) ASC, id ASC` — `list_children`. */
function positionThenIdKey(row: Record<string, unknown>): SortKey {
  return [keysetPosition(row), (row['id'] as string) ?? '']
}

/** `ORDER BY id ASC` — `list_by_type`, `list_by_tag` (`bt.block_id` ≡ `b.id`),
 *  `list_agenda` and `list_backlinks` (`bl.source_id` ≡ `b.id`). */
export function idKey(row: Record<string, unknown>): SortKey {
  return [(row['id'] as string) ?? '']
}

/**
 * Validate a `list_blocks` limit exactly as `list_blocks_inner` does: absent
 * falls to {@link DEFAULT_PAGE_SIZE}, anything outside `[1, 100]` is a loud
 * `Validation` error rather than a silent clamp (the whole point of the strict
 * bound is that an over-large ask FAILS instead of
 * being truncated with no signal, so a mock that accepted it would train callers
 * on a contract the backend rejects).
 */
function listBlocksLimit(raw: unknown): number {
  if (raw == null) return DEFAULT_PAGE_SIZE
  const limit = raw as number
  if (!Number.isInteger(limit) || limit < 1 || limit > LIST_BLOCKS_MAX_LIMIT) {
    throw validationRejection(
      `list_blocks limit must be in [1, ${LIST_BLOCKS_MAX_LIMIT}]; got ${String(limit)}. ` +
        `For larger result sets, use cursor pagination.`,
    )
  }
  return limit
}

/**
 * The slots the backend's `Cursor` stashes a branch's sort key in, AHEAD of the
 * trailing `id` every keyset ends on — in key order, so `slots[i]` names where
 * `key[i]` goes. EMPTY for the `ORDER BY id ASC` branches, whose keyset is the
 * id alone (`Cursor::for_id`).
 *
 * Not free strings: the backend's `Cursor`
 * (`agaric-store/src/pagination/mod.rs`) is a fixed struct with five optional
 * slots that different queries REUSE — `list_agenda_range` stashes its
 * `ac.date` in `deleted_at` — so the set of populated slots is precisely which
 * keyset a cursor was minted on, and inventing a slot name here would mint a
 * cursor no backend query can produce.
 *
 * A LIST rather than one lead slot because `list_page_history` populates two of
 * them at once: `Cursor::for_history_full` puts `created_at` in `deleted_at`,
 * `seq` in `seq` and `device_id` in `id` — the "composite overload" the
 * `Cursor` doc block names, and the reason the struct has never grown a field
 * per query. `list_block_history` shares that keyset.
 */
type CursorSlot = 'position' | 'deleted_at' | 'seq'

/** Cursor schema version — mirrors `CURRENT_CURSOR_VERSION`. */
const BLOCKS_CURSOR_VERSION = 1

/**
 * The mock's page cursor: the {@link SortKey} of the last row on the page it
 * was minted for, written in the backend's own `Cursor` shape.
 *
 * ## Why not a mock-local blob
 *
 * A mock-local blob (say `btoa(JSON.stringify({ key, version }))`) would be
 * justified only on the grounds that neither stack ever decodes the other's
 * cursor, so only the PAGE the cursor lands on has to match. That reasoning
 * makes divergence invisible rather than acceptable: the conformance harness
 * could not compare any cursor property cross-stack, so the shape would be free
 * to drift.
 *
 * It is the backend's shape: `URL_SAFE_NO_PAD` base64 of
 * `{ id, ...<slots>, version }`, matching `Cursor::encode`. Same reasoning
 * that makes `run_advanced_query`'s cursor byte-faithful to `QueryCursor` —
 * and the standard alphabet would be a defect on its own terms, since
 * a `+` or `/` in a cursor is not URL-safe where the backend guarantees it is.
 *
 * The branch's keyset is still what keeps the cursor honest: an `ORDER BY id`
 * branch mints `{ id }` and the `(position, id)` branch `{ id, position }`, so
 * a cursor cannot be silently reinterpreted under the wrong order — and now
 * the presence of the slot is the SAME discriminator the backend uses.
 */
function encodeBlocksCursor(key: SortKey, slots: readonly CursorSlot[]): string {
  const payload: Record<string, unknown> = { id: String(key.at(-1) ?? '') }
  slots.forEach((slot, i) => {
    // Every `Cursor` slot is `#[serde(skip_serializing_if = "Option::is_none")]`,
    // so a NULL component is an ABSENT key on the backend, not a null one.
    if (key[i] !== null) payload[slot] = key[i]
  })
  payload['version'] = BLOCKS_CURSOR_VERSION
  return utf8ToBase64Url(JSON.stringify(payload))
}

/** The value a bind function falls back to when a cursor omits `slot` — see
 *  {@link decodeBlocksCursor} for why a missing slot is a sentinel, not a
 *  refusal, and which branch each sentinel is chosen for. `seq` mirrors
 *  `c.seq.unwrap_or(0)` in both history queries; `deleted_at` is the `None`
 *  that sorts a titleless group last. */
function slotSentinel(slot: CursorSlot): number | null {
  if (slot === 'position') return NULL_POSITION_SENTINEL
  return slot === 'seq' ? 0 : null
}

/**
 * Decode a cursor minted by {@link encodeBlocksCursor} back into the branch's
 * {@link SortKey}; a malformed one is a `Validation` error, as `Cursor::decode`
 * is on the backend. The base64 itself is held to the backend's alphabet: see
 * {@link isBase64UrlNoPad} for why a standard-alphabet
 * or padded token — which `atob` would tolerate — is rejected here too,
 * rather than accepted where `URL_SAFE_NO_PAD.decode` refuses it.
 *
 * A cursor minted on one keyset and replayed on another is NOT rejected — it
 * is reinterpreted, exactly as `Cursor::decode` reinterprets it. `Cursor` has
 * no `deny_unknown_fields`, so a payload naming a slot
 * this branch never reads is accepted and the extra slot is ignored (a slot
 * absent from `slots` below). And a payload MISSING a slot this branch reads is
 * also accepted, not refused: `position_keyset_binds`
 * (`agaric-store/src/pagination/mod.rs`), `list_agenda_range`'s own
 * bind (`src-tauri/agaric-store/src/pagination/agenda.rs`) and both history
 * queries' `c.seq.unwrap_or(0)`
 * all `unwrap_or` a missing slot to a SENTINEL rather than reject the cursor, so
 * the query pages from that sentinel key instead of refusing the request.
 * Rejecting a missing slot here made the mock STRICTER than production in the
 * opposite direction from the one this harness exists to close. The `deleted_at`
 * slot carries a different column on each branch
 * that reads it, so one sentinel can only match one of them, and it matches
 * the grouped-backlink reader — the only branch either stack MINTS a cursor
 * without the slot from, where `Cursor::for_group(_, None)` means a titleless
 * group. The rest are unreachable and left open: `pagination::list_trash`
 * REFUSES a cursor without it (`cursor missing deleted_at for trash query`)
 * and so do `pagination::list_page_history` and `list_block_history` (`cursor
 * missing created_at for history query`), while `list_agenda_range` binds `""`
 * (`pagination/agenda.rs`) where this decodes `null`.
 *
 * A MISSING `version` is accepted as 1, exactly as `Cursor::decode` accepts a
 * pre-versioning cursor; any other version is rejected.
 */
function decodeBlocksCursor(raw: unknown, slots: readonly CursorSlot[]): SortKey | null {
  if (raw == null) return null
  const invalid = (): never => {
    throw validationRejection('invalid pagination cursor')
  }
  if (typeof raw !== 'string') return invalid()
  if (!isBase64UrlNoPad(raw)) return invalid()
  let decoded: unknown
  try {
    decoded = JSON.parse(base64UrlToUtf8(raw, { fatal: true })) as unknown
  } catch {
    return invalid()
  }
  if (decoded === null || typeof decoded !== 'object') return invalid()
  const obj = decoded as Record<string, unknown>
  // ABSENT → 1 (the pre-versioning cursor `Cursor::decode` accepts). Present
  // but `null` is NOT absent: the backend reads the slot with `value.get(...)`,
  // takes the `Some(Value::Null)` arm and fails `as_u64` with "invalid version
  // field". A `??` here would have coalesced that into the legacy-cursor path
  // and accepted a cursor the backend rejects.
  const rawVersion = obj['version']
  const version = rawVersion === undefined ? BLOCKS_CURSOR_VERSION : rawVersion
  if (version !== BLOCKS_CURSOR_VERSION) return invalid()
  const id = obj['id']
  if (typeof id !== 'string') return invalid()
  const key: (string | number | null)[] = []
  for (const slot of slots) {
    const value = obj[slot]
    // Absent or explicit `null` — the backend's `#[serde(default)]` Option
    // slots read both the same way — defaults to the sentinel the matching bind
    // function falls back to, rather than refusing the cursor.
    if (value === undefined || value === null) {
      key.push(slotSentinel(slot))
      continue
    }
    if (typeof value !== 'string' && typeof value !== 'number') return invalid()
    key.push(value)
  }
  key.push(id)
  return key
}

/**
 * Order `rows` by `keyOf` and take one keyset page, mirroring the backend's
 * `ORDER BY … LIMIT ?limit + 1` + `build_page_response`: keep the rows strictly
 * after the cursor key, fetch one more than asked, and let that extra row —
 * present or not — decide `has_more`. `next_cursor` is minted ONLY when
 * `has_more`, exactly as `build_page_response` does, so a last page cannot hand
 * the caller a cursor that would fetch nothing.
 *
 * `totalCount` is a PARAMETER rather than a hard-coded `null` because
 * `build_page_response` is not the last word on it: it always returns
 * `total_count: None`, and `list_blocks_inner`'s `block_type` arm then
 * OVERWRITES that with `Some(count_blocks_by_type(…))` to drive the PageBrowser
 * "X of Y" chip. Four of the five branches pass `null` here; the `blockType`
 * branch passes the count.
 *
 * `compare` is the branch's `ORDER BY`; every ascending keyset takes the
 * default, `list_trash` passes {@link compareTrashKeys}.
 */
export function paginateKeyset(
  rows: Record<string, unknown>[],
  keyOf: (row: Record<string, unknown>) => SortKey,
  limit: number,
  rawCursor: unknown,
  totalCount: number | null,
  slots: readonly CursorSlot[],
  compare: (x: SortKey, y: SortKey) => number = compareSortKeys,
): {
  items: Record<string, unknown>[]
  next_cursor: string | null
  has_more: boolean
  total_count: number | null
} {
  const ordered = rows.toSorted((x, y) => compare(keyOf(x), keyOf(y)))
  const cursorKey = decodeBlocksCursor(rawCursor, slots)
  const after =
    cursorKey === null ? ordered : ordered.filter((b) => compare(keyOf(b), cursorKey) > 0)
  const fetched = after.slice(0, limit + 1)
  const hasMore = fetched.length > limit
  const items = hasMore ? fetched.slice(0, limit) : fetched
  const last = items.at(-1)
  return {
    items,
    next_cursor: hasMore && last ? encodeBlocksCursor(keyOf(last), slots) : null,
    has_more: hasMore,
    total_count: totalCount,
  }
}

/**
 * The `agenda_cache.date` a block would carry for a range query, or `null` when
 * it holds none inside `[start, end]`. This is the `ac.date` that
 * `list_agenda_range` ORDERS ON, so it is the leading component of that
 * branch's keyset.
 *
 * KNOWN MODELLING GAP (pre-existing, not introduced by the keyset work): the
 * mock has no `agenda_cache` table, only the two date COLUMNS. The backend's
 * cache is keyed `(date, block_id)`, so a block whose `due_date` and
 * `scheduled_date` are two DIFFERENT in-range dates has TWO rows there and is
 * returned TWICE by an unsourced range query; the mock returns it once, at the
 * earlier of the two dates. A `source`-qualified range query has exactly one
 * candidate column and is unaffected.
 */
function agendaRangeDate(
  row: Record<string, unknown>,
  range: { start: string; end: string },
  source: string | null,
): string | null {
  const inRange = (d: unknown): string | null =>
    typeof d === 'string' && d >= range.start && d <= range.end ? d : null
  if (source === 'column:due_date') return inRange(row['due_date'])
  if (source === 'column:scheduled_date') return inRange(row['scheduled_date'])
  const candidates = [inRange(row['due_date']), inRange(row['scheduled_date'])].filter(
    (d): d is string => d !== null,
  )
  return candidates.length === 0 ? null : (candidates.toSorted()[0] as string)
}

// ---------------------------------------------------------------------------
// `duplicate_block`
// ---------------------------------------------------------------------------

type OpRefs = Array<{ device_id: string; seq: number }>

/** The column-backed keys a copy carries after its task state, in the order the backend writes them. */
const DUPLICATED_COLUMNS = ['priority', 'scheduled_date', 'due_date'] as const

/**
 * `rootId` and its live descendants in pre-order, children by
 * `(position, id)`. A nested page is not content, so neither it nor anything
 * under it is copied.
 */
export function duplicateSubtree(rootId: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const visit = (row: Record<string, unknown>): void => {
    out.push(row)
    const children = [...blocks.values()]
      .filter(
        (b) =>
          b['parent_id'] === row['id'] && b['deleted_at'] == null && b['block_type'] !== 'page',
      )
      .toSorted(comparePositionThenId)
    for (const child of children) visit(child)
  }
  const root = blocks.get(rootId)
  if (root) visit(root)
  return out
}

/**
 * Create a copy of `src` under `parentId` at the 0-based live `slot`, then
 * write its carried properties: `listStyle`, the four columns, then every other
 * key in byte order. A task carries no `listStyle`: the backend copies through
 * a Document buffer, where a task has none. Each appended op's ref
 * lands in `opRefs`. The backend's `created_at` / `completed_at` writes are left
 * out: the conformance digest (`RawOp::canonicalize`) and properties query drop
 * both keys.
 */
export function duplicateRow(
  src: Record<string, unknown>,
  parentId: string | null,
  slot: number,
  opRefs: OpRefs,
): Record<string, unknown> {
  const id = fakeId()
  const row: Record<string, unknown> = {
    id,
    block_type: 'content',
    content: (src['content'] as string | null) ?? null,
    parent_id: parentId,
    page_id: (src['page_id'] as string | null) ?? null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
  }
  blocks.set(id, row)
  indexLinks(row, new Map())
  insertAtSlotAndRenumber(parentId, id, slot)
  const record = (op: { device_id: string; seq: number }): void => {
    opRefs.push({ device_id: op.device_id, seq: op.seq })
  }
  record(
    pushOp('create_block', {
      block_id: id,
      content: row['content'],
      parent_id: parentId,
      block_type: 'content',
      position: row['position'],
    }),
  )
  const srcProps = properties.get(src['id'] as string) ?? new Map<string, Record<string, unknown>>()
  const copyProperty = (key: string): void => {
    const prop = srcProps.get(key)
    if (prop == null) return
    if (!properties.has(id)) properties.set(id, new Map())
    properties.get(id)?.set(key, 'block_id' in prop ? { ...prop, block_id: id } : { ...prop })
    record(pushOp('set_property', { block_id: id, key, from_value: null }))
  }
  if (src['todo_state'] == null) copyProperty(LIST_STYLE_KEY)
  const copyColumn = (column: string): void => {
    if (src[column] == null) return
    row[column] = src[column]
    record(pushOp('set_property', { block_id: id, key: column, from_value: null }))
  }
  // A task's line writes its Tasks signifiers before its `key::` lines.
  const todo = src['todo_state']
  const task = taskLineOf(
    src,
    typeof todo === 'string' && Object.hasOwn(TASK_STATE_TO_MARKER, todo),
  )
  const signified = [...task.keys].filter((key) => key !== 'completed_at')
  copyColumn('todo_state')
  for (const key of signified) {
    if (key === 'repeat') copyProperty(key)
    else copyColumn(key)
  }
  for (const column of DUPLICATED_COLUMNS) if (!task.keys.has(column)) copyColumn(column)
  const customKeys = [...srcProps.keys()]
    // The reserved keys the backend's buffer render leaves out: they
    // describe the original (its space, timestamps, one occurrence of its
    // recurrence, template). The rule itself is copied.
    .filter((key) => key !== LIST_STYLE_KEY && !INLINE_PROPERTY_RESERVED_KEYS.has(key))
    .filter((key) => !task.keys.has(key))
    .toSorted(compareUtf8Bytes)
  for (const key of customKeys) copyProperty(key)
  return row
}

/** A file a copied block takes along, under its own new id. */
interface CopiedFile {
  id: string
  source: Record<string, unknown>
}

/** `CopiedFiles::attached_to`: a copy's files for those attached to block `id`, in the order listed. */
const filesToCopy = (id: string): CopiedFile[] =>
  attachmentsOf(id).map((source) => ({ id: fakeId(), source }))

/** `name_copies`: `content` naming the copies of the files it names. */
const namingCopies = (content: string, files: readonly CopiedFile[]): string =>
  files.reduce(
    (text, { id, source }) =>
      text.replaceAll(`attachment:${String(source['id'])}`, `attachment:${id}`),
    content,
  )

/** `CopiedFiles::attach_in_tx`: an `add_attachment` for each file, sharing the source's bytes. */
function attachCopies(blockId: string, files: readonly CopiedFile[], opRefs: OpRefs): void {
  for (const { id, source } of files) {
    attachments.set(id, { ...source, id, block_id: blockId, created_at: Date.now() })
    const bytes = attachmentBytes.get(source['id'] as string)
    if (bytes !== undefined) attachmentBytes.set(id, bytes)
    const { device_id, seq } = pushOp('add_attachment', {
      attachment_id: id,
      block_id: blockId,
      mime_type: source['mime_type'],
      filename: source['filename'],
      size_bytes: source['size_bytes'],
      fs_path: source['fs_path'],
    })
    opRefs.push({ device_id, seq })
  }
}

// ---------------------------------------------------------------------------
// `paste_blocks`
// ---------------------------------------------------------------------------

interface PlannedPaste {
  content: string
  depth: number
  /** The list style a pasted item's marker gives: `-` and `*` a bullet, `N.` numbered. */
  listStyle?: 'bullet' | 'ordered'
  /** Read from a checkbox after the marker (`- [ ] `), the block's `todo_state` (#5160 D6). */
  todoState?: TodoState
  /** Whether it reads as plain text, `is_paragraph`. */
  paragraph: boolean
  /** The files of the block it was copied from. */
  files: CopiedFile[]
}

/** The line of a copied block that names its files. */
const FILES_LINE = /(?:^|\n) *attachments:: (.*)$/

/** `take_file_lines` and `CopiedFiles::named`: take the files' lines off `planned`, and give the files they name. */
function takeFiles(planned: readonly PlannedPaste[], warnings: string[]): void {
  for (const block of planned) {
    const line = FILES_LINE.exec(block.content)?.[1] ?? ''
    block.content = block.content.replace(FILES_LINE, '')
    for (const [, name, id] of line.matchAll(/\[([^[\]]*)\]\(attachment:([0-9A-Za-z]+)\)/g)) {
      const source = attachments.get(id as string)
      if (source) block.files.push({ id: fakeId(), source })
      else warnings.push(`\`${name}\` was not pasted: it has been removed since the copy`)
    }
  }
  const files = planned.flatMap((block) => block.files)
  for (const block of planned) block.content = namingCopies(block.content, files)
}

/**
 * Clipboard text as `import::read_pasted_text` reads it, in the
 * Document dialect, as the blocks the mock plans, and the reader's warnings.
 * The backend stores a block's `key:: value` lines as properties, through
 * their definitions; the mock models none of that and keeps them as text
 * lines.
 */
function plannedFromText({ kind, text }: PasteInput): {
  planned: PlannedPaste[]
  warnings: string[]
} {
  const read = readPastedText(text)
  const planned = read.blocks.map((block) => {
    const lines = block.properties.map(([key, value]) => `${key}:: ${value}`)
    const one: PlannedPaste = {
      content: [block.content, ...lines].join('\n'),
      depth: block.depth,
      paragraph:
        block.depth === 0 &&
        block.listStyle === null &&
        block.todoState === null &&
        lines.length === 0 &&
        !CONSTRUCT_RE.test(block.content),
      files: [],
    }
    if (block.listStyle !== null) one.listStyle = block.listStyle
    if (block.todoState !== null) one.todoState = block.todoState
    return one
  })
  if (kind === 'blocks') takeFiles(planned, read.warnings)
  return { planned, warnings: read.warnings }
}

/** `bullet_opening_tasks` (`commands/journal.rs`): a `- ` before each bare checkbox of the tasks `text` opens with. */
const bulletOpeningTasks = (text: string): string =>
  text.replace(/^(?:[ \t]*(?:(?:[-*] )?\[[ xX/-]\](?: .*)?)?(?:\n|$))+/, (opening) =>
    opening.replace(/^([ \t]*)\[/gm, '$1- ['),
  )

/** What `is_paragraph` tells from plain text: a quote, table, `$$` block, heading, rule or fence. */
const CONSTRUCT_RE = /^(?:>|\||\$\$|#{1,6}(?:\s|$)|([-*_])\1{2,}$)|^\s*(?:`{3}|~{3})/m

/** Where a paste into a block's text goes, `PasteSplice::landing`. */
type Landing = 'inText' | 'inPlace' | 'above' | 'below'

function landingOf(
  planned: readonly PlannedPaste[],
  splice: PasteSplice | null,
  whole: boolean,
): Landing {
  if (splice === null) return 'below'
  const starts = /^(?:>|#{1,6})?\s*$/.test(splice.before)
  const ends = splice.after === ''
  const joins = planned.length === 1 || !(starts || ends)
  if (!whole && joins && planned.every((block) => block.paragraph)) return 'inText'
  if (!starts) return 'below'
  return ends ? 'inPlace' : 'above'
}

/** `PasteSplice::join`: `before` starts the first block and `after` ends the last. */
function joinSplice(planned: readonly PlannedPaste[], splice: PasteSplice): PlannedPaste[] {
  const joined = planned.map((block) => ({ ...block }))
  const first = joined[0] as PlannedPaste
  const last = joined.at(-1) as PlannedPaste
  last.content += splice.after
  first.content = splice.before + first.content
  return joined
}

/** Live block `id` and everything live under it, in document order. */
function liveSubtree(id: string): Record<string, unknown>[] {
  const row = blocks.get(id)
  if (!row || row['deleted_at'] != null) return []
  const children = [...blocks.values()]
    .filter((b) => b['parent_id'] === id)
    .toSorted(comparePositionThenId)
  return [row, ...children.flatMap((child) => liveSubtree(child['id'] as string))]
}

/** The live children of `parentId`, in order. */
export const liveChildren = (parentId: string | null): Record<string, unknown>[] =>
  [...blocks.values()]
    .filter((b) => (b['parent_id'] ?? null) === parentId && b['deleted_at'] == null)
    .toSorted(comparePositionThenId)

/**
 * `move_cut_blocks_in_tx`: the blocks a cut took away, restored and moved to
 * `anchor`, where `landing` says; null unless all of them are in the Trash. An
 * empty anchor they took the place of (`inPlace`) goes to the Trash.
 */
function moveCutBlocks(
  cut: readonly string[],
  anchor: Record<string, unknown>,
  landing: Landing,
): { blocks: Record<string, unknown>[]; op_refs: OpRefs } | null {
  if (cut.length === 0 || !cut.every((id) => blocks.get(id)?.['deleted_at'] != null)) return null
  // The names are checked once what is above the cut blocks is in the Trash again.
  return restoreRefusingDuplicateNames(() => restoreAndMove(cut, anchor, landing))
}

function restoreAndMove(
  cut: readonly string[],
  anchor: Record<string, unknown>,
  landing: Landing,
): { blocks: Record<string, unknown>[]; op_refs: OpRefs } {
  const anchorId = anchor['id'] as string
  const parentId = (anchor['parent_id'] as string | null) ?? null
  const wasDeleted = [...blocks.values()].filter((b) => b['deleted_at'] != null)
  const opRefs: OpRefs = []
  for (const id of cut) {
    // One restore can bring back another cut block; the backend appends its op all the same.
    restoreCohort(blocks, id)
    const { device_id, seq } = pushOp('restore_block', { block_id: id })
    opRefs.push({ device_id, seq })
  }
  // The slot among the blocks that stay: something above a cut block can be back beside the anchor.
  const siblings = liveChildren(parentId).filter((b) => !cut.includes(b['id'] as string))
  const slot = siblings.findIndex((b) => b['id'] === anchorId)
  const move = blocksHandlers.move_blocks_batch({
    blockIds: cut,
    newParentId: parentId,
    newIndex: landing === 'below' ? slot + 1 : slot,
  })
  opRefs.push(...move.op_refs)
  const moved = cut.flatMap((id) => liveSubtree(id))
  const restored = new Set(
    wasDeleted.filter((b) => b['deleted_at'] == null && !moved.includes(b)).map((b) => b['id']),
  )
  const gone = [...restored].filter((id) => !restored.has(blocks.get(id as string)?.['parent_id']))
  if (landing === 'inPlace' && liveSubtree(anchorId).length === 1) gone.push(anchorId)
  for (const blockId of gone) opRefs.push(...blocksHandlers.delete_block({ blockId }).op_refs)
  return { blocks: moved.filter((b) => b['block_type'] === 'content'), op_refs: opRefs }
}

/**
 * Write block `id`'s pasted list style and task state, each a `set_property`
 * op, in the order `apply_block_properties` writes them (the backend's task
 * stamps are outside the conformance digest).
 */
function writePastedMarks(
  id: string,
  row: Record<string, unknown>,
  block: PlannedPaste,
  opRefs: OpRefs,
): void {
  if (block.listStyle) {
    if (!properties.has(id)) properties.set(id, new Map())
    properties.get(id)?.set(LIST_STYLE_KEY, {
      block_id: id,
      key: LIST_STYLE_KEY,
      value_text: block.listStyle,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
    const styleOp = pushOp('set_property', { block_id: id, key: LIST_STYLE_KEY, from_value: null })
    opRefs.push({ device_id: styleOp.device_id, seq: styleOp.seq })
  }
  if (block.todoState) {
    row['todo_state'] = block.todoState
    const stateOp = pushOp('set_property', { block_id: id, key: 'todo_state', from_value: null })
    opRefs.push({ device_id: stateOp.device_id, seq: stateOp.seq })
  }
}

/**
 * Create one pasted content row under `parentId` at the live `slot`, with the
 * list style and `todo_state` its markers read, written after the create as
 * `create_parsed_blocks` writes them.
 */
function pasteRow(
  block: PlannedPaste,
  content: string,
  parentId: string | null,
  pageId: string | null,
  slot: number,
  opRefs: OpRefs,
): Record<string, unknown> {
  const id = fakeId()
  const row: Record<string, unknown> = {
    id,
    block_type: 'content',
    content,
    parent_id: parentId,
    page_id: pageId,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
  }
  blocks.set(id, row)
  indexLinks(row, new Map())
  insertAtSlotAndRenumber(parentId, id, slot)
  const op = pushOp('create_block', {
    block_id: id,
    content,
    parent_id: parentId,
    block_type: 'content',
    position: row['position'],
  })
  opRefs.push({ device_id: op.device_id, seq: op.seq })
  writePastedMarks(id, row, block, opRefs)
  return row
}

/**
 * Refuse naming `tagId` `name` when another live tag of its space holds
 * that name under `nameKey`. Mock twin of `reject_duplicate_tag_name`
 * (`src-tauri/src/commands/blocks/crud.rs`).
 */
function rejectDuplicateTagName(tagId: string, name: string): void {
  const spaceId = blocks.get(tagId)?.['space_id'] ?? null
  if (spaceId === null) return
  const wanted = nameKey(name)
  for (const b of blocks.values()) {
    if (b['block_type'] !== 'tag' || b['deleted_at'] || b['id'] === tagId) continue
    if (b['space_id'] !== spaceId || b['content'] == null) continue
    if (nameKey(b['content'] as string) !== wanted) continue
    throw appErrorRejection({
      kind: 'validation',
      code: 'DuplicatePageTitle',
      message: `a tag named '${name}' already exists in this space`,
    })
  }
}

/**
 * Refuse a new tag name holding whitespace. Mock twin of
 * `reject_spaced_tag_name` (`src-tauri/src/commands/blocks/crud.rs`).
 */
function rejectSpacedTagName(name: string): void {
  if (!/\p{White_Space}/u.test(name)) return
  throw appErrorRejection({
    kind: 'validation',
    code: 'TagNameWhitespace',
    message: `the tag name '${name}' holds whitespace; use '-' instead`,
  })
}

/**
 * What renaming the page or tag `block` from `from` to `toText` takes
 * along. Mock twin of `tag_path_rename` (`src-tauri/src/commands/tag_pages.rs`):
 * a tag and its page are renamed together, so this answers the other one and
 * the name it moves to. A page is refused a title under `Tag/` unless it is a
 * live tag's page, and a live tag's page a title off the path.
 */
function tagPathRename(
  block: Record<string, unknown>,
  from: string,
  toText: string,
): { partner: Record<string, unknown>; name: string } | null {
  if (block['block_type'] === 'page' && nameKey(from) !== nameKey(toText)) {
    const fromTag = tagOfPageTitle(from)
    const spaceId = ownerSpaceOf(block)
    const tag =
      fromTag === null || spaceId === null
        ? undefined
        : [...blocks.values()].find(
            (b) =>
              b['block_type'] === 'tag' &&
              !b['deleted_at'] &&
              b['space_id'] === spaceId &&
              b['content'] != null &&
              nameKey(b['content'] as string) === nameKey(fromTag),
          )
    const name = tagOfPageTitle(toText)
    if (tag !== undefined && name !== null && name !== '') return { partner: tag, name }
    if (tag !== undefined) throw reservedTagPageTitle(from)
    if (name !== null) throw reservedTagPageTitle(toText)
    return null
  }
  if (block['block_type'] !== 'tag' || from === toText) return null
  const spaceId = (block['space_id'] as string | null | undefined) ?? null
  const holder = spaceId === null ? null : pageNameHolder(tagPageTitle(from), spaceId)
  const page = holder?.by === 'title' ? blocks.get(holder.id) : undefined
  return page === undefined ? null : { partner: page, name: tagPageTitle(toText) }
}

/** Mock twin of `taken_by_another`: a clash of the partner's name is coded as one. */
function takenByAnother(err: unknown): unknown {
  const e = err as Partial<AppError> | null
  if (e?.kind !== 'validation' || e.code !== 'DuplicatePageTitle') return err
  return appErrorRejection({
    kind: 'validation',
    code: 'TagPageTitleTaken',
    message: e.message ?? '',
  })
}

/**
 * Write `toText` to the live block `b`: the name rules, the text, its links
 * and the `edit_block` op. Mock twin of `write_edit_in_tx`
 * (`src-tauri/src/commands/blocks/crud.rs`).
 */
function writeEdit(b: Record<string, unknown>, toText: string): MockOpLogEntry {
  const blockId = b['id'] as string
  const oldContent = b['content'] as string | null
  if (b['block_type'] === 'page') rejectDuplicatePageTitle(b, toText)
  if (b['block_type'] === 'tag') {
    rejectSpacedTagName(toText)
    rejectDuplicateTagName(blockId, toText)
  }
  rejectCrossSpaceTokens(definitionSpaceOf(blockId), toText, blockId)
  const linked = linkedTargets(b)
  b['content'] = toText
  indexLinks(b, linked)
  return pushOp('edit_block', {
    block_id: blockId,
    to_text: toText,
    from_text: oldContent,
  })
}

/**
 * Refuse titling `page` `title` when another live page of its space
 * holds that name, as its title or an alias. Mock twin of
 * `reject_duplicate_page_title` (`src-tauri/src/commands/blocks/crud.rs`); the
 * page itself is not its own clash.
 */
function rejectDuplicatePageTitle(page: Record<string, unknown>, title: string): void {
  const spaceId = ownerSpaceOf(page)
  const holder = spaceId === null ? null : pageNameHolder(title, spaceId, page['id'] as string)
  if (holder) throw pageNameRefusal(holder, title)
}

/**
 * The name rule for page or tag `b` a restore or a move brings into the space
 * it holds now: a page's title and its aliases. Mock twin of the per-block
 * check in `reject_taken_names`.
 */
function rejectDuplicateName(b: Record<string, unknown>): void {
  if (typeof b['content'] !== 'string') return
  if (b['block_type'] === 'tag') rejectDuplicateTagName(b['id'] as string, b['content'])
  const spaceId = ownerSpaceOf(b)
  if (b['block_type'] === 'page' && spaceId !== null) rejectTakenPageNames(b, spaceId)
}

/**
 * Run `restore`, then refuse it, undoing every row it revived,
 * when it brought a page or tag back under a name another live page or tag of
 * its space holds. Mock twin of `reject_taken_names`, which runs after the
 * backend's writes inside the transaction its refusal rolls back.
 */
function restoreRefusingDuplicateNames<T>(restore: () => T): T {
  const deletedBefore = new Map([...blocks].map(([id, b]) => [id, b['deleted_at']]))
  const result = restore()
  const restored = [...blocks].filter(([id, b]) => !b['deleted_at'] && deletedBefore.get(id))
  try {
    for (const [, b] of restored) rejectDuplicateName(b)
  } catch (err) {
    for (const [id, deletedAt] of deletedBefore) {
      const b = blocks.get(id)
      if (b && b['deleted_at'] !== deletedAt) b['deleted_at'] = deletedAt
    }
    throw err
  }
  relinkRestored(restored.map(([id]) => id))
  return result
}

/** The column a reserved key of a batch spec's `properties` lands in, and its value channel. */
const BATCH_RESERVED_CHANNEL: Record<string, 'value_text' | 'value_date'> = {
  todo_state: 'value_text',
  priority: 'value_text',
  due_date: 'value_date',
  scheduled_date: 'value_date',
}

/** One `typedProperties` value of a batch spec: `SetPropertyArgs`. */
interface BatchTypedValue {
  value_text?: string | null
  value_num?: number | null
  value_date?: string | null
  value_ref?: string | null
  value_bool?: boolean | null
  value_list?: Array<string | number> | null
}

/**
 * The refusals `create_blocks_batch_inner` makes for one spec, before the
 * first write: `validate_spec_shapes` (a `parentIndex` names an earlier spec
 * and never sits beside a `parentId`), then what `set_property_in_tx` checks
 * of each value (a reserved key's value, one typed value, a calendar date).
 */
function assertBatchSpec(spec: Record<string, unknown>, i: number): void {
  const parentIndex = (spec['parentIndex'] as number | null | undefined) ?? null
  if (parentIndex !== null) {
    if (spec['parentId'] != null) {
      throw validationRejection(`spec ${i}: parentId and parentIndex cannot both be set`)
    }
    if (!Number.isInteger(parentIndex) || parentIndex < 0 || parentIndex >= i) {
      throw validationRejection(`spec ${i}: parentIndex ${parentIndex} must name an earlier spec`)
    }
  }
  const props = (spec['properties'] as Record<string, string> | undefined) ?? {}
  for (const [key, value] of Object.entries(props)) {
    const channel = BATCH_RESERVED_CHANNEL[key]
    if (channel !== undefined) assertValidReservedPropertyValue(key, channel, value)
  }
  const typed = (spec['typedProperties'] as Record<string, BatchTypedValue> | undefined) ?? {}
  for (const value of Object.values(typed)) {
    const fields = [value.value_text, value.value_num, value.value_date, value.value_ref]
    const count = [...fields, value.value_bool, value.value_list].filter((v) => v != null).length
    if (count !== 1) {
      throw validationRejection(
        `SetProperty must have exactly 1 non-null value field, found ${count}`,
      )
    }
    if (value.value_date != null) {
      if (value.value_date.trim() === '') throw validationRejection('set_property.value_date.empty')
      assertValidDateFormat(value.value_date)
    }
  }
}

/** A batch spec's parent: `parentId`, or the block of the earlier spec `parentIndex` names. */
function batchParentId(
  spec: Record<string, unknown>,
  created: ReadonlyArray<Record<string, unknown>>,
): string | null {
  const parentIndex = (spec['parentIndex'] as number | null | undefined) ?? null
  if (parentIndex === null) return (spec['parentId'] as string | null) ?? null
  return created[parentIndex]?.['id'] as string
}

/** Write a batch spec's `typedProperties` on block `id`, returning one op ref each. */
function writeBatchTypedProperties(
  id: string,
  spec: Record<string, unknown>,
): Array<{ device_id: string; seq: number }> {
  const typed = (spec['typedProperties'] as Record<string, BatchTypedValue> | undefined) ?? {}
  return Object.entries(typed).map(([key, value]) => {
    const fields = {
      value_text: value.value_text ?? null,
      value_num: value.value_num ?? null,
      value_date: value.value_date ?? null,
      value_ref: value.value_ref ?? null,
      value_bool: value.value_bool == null ? null : value.value_bool ? 1 : 0,
      ...listField({ value_list: value.value_list ?? null }),
    }
    if (!properties.has(id)) properties.set(id, new Map())
    properties.get(id)?.set(key, { block_id: id, key, ...storedPropertyFields(id, key, fields) })
    const op = pushOp('set_property', { block_id: id, key, ...fields })
    return { device_id: op.device_id, seq: op.seq }
  })
}

/**
 * The live saved views of the space `spaceId` (none when it is no
 * space), in id order: a delete of the space takes them with it
 * (`saved_views_of_space_in_tx`).
 */
function savedViewsOfSpace(spaceId: string): string[] {
  if (properties.get(spaceId)?.get('is_space')?.['value_text'] !== 'true') return []
  return [...blocks.values()]
    .filter(
      (b) =>
        b['block_type'] === 'page' &&
        !b['deleted_at'] &&
        b['space_id'] === spaceId &&
        isSavedViewPage(b),
    )
    .map((b) => b['id'] as string)
    .toSorted()
}

/**
 * `validate_parent_in_tx`: the parent is a live block. The tag view is
 * read-only; `create_block_in_tx` rejects a tag parent. Then
 * `validate_content_refs_in_space`, against the parent's space: a page
 * resolves its space through itself, so it is skipped, as there.
 */
function assertCreateParent(
  parentId: string | null,
  createParent: Record<string, unknown> | null | undefined,
  blockType: string,
  content: unknown,
): void {
  if (parentId == null) return
  if (!createParent || createParent['deleted_at'] != null) {
    throw notFoundRejection(`parent block '${parentId}'`)
  }
  if (createParent['block_type'] === 'tag') {
    throw validationRejection(
      `cannot create a block under tag '${parentId}': the tag view is read-only`,
    )
  }
  if (blockType !== 'page') {
    rejectCrossSpaceTokens(definitionSpaceOf(parentId), (content as string | null) ?? '', parentId)
  }
}

/**
 * The row a `create_block` of a tag or page resolves to instead of creating
 * one, or `undefined` to create.
 *
 * A live tag already named `content` in the space is the answer: its
 * own row back, nothing created, no op appended. The match is the name key
 * (`create_tag_in_space_inner`), smallest id first, so a case variant or
 * a padded spelling resolves too. A new tag name with a space is refused.
 *
 * A page goes through `create_page_in_space_inner`, which resolves a title
 * already held in the space (`nameKey`) to that page's own row,
 * creating nothing and appending no op, and refuses another page's alias
 * (`createPageInSpace`).
 */
function existingNamedBlock(
  blockType: string,
  content: unknown,
  spaceId: string,
): Record<string, unknown> | undefined {
  if (blockType === 'tag') {
    const name = (content as string) ?? ''
    const wanted = nameKey(name)
    const existing = [...blocks.values()]
      .filter(
        (b) =>
          b['block_type'] === 'tag' &&
          !b['deleted_at'] &&
          b['space_id'] === spaceId &&
          b['content'] != null &&
          nameKey(b['content'] as string) === wanted,
      )
      .toSorted((x, y) => compareUtf8Bytes(x['id'] as string, y['id'] as string))[0]
    if (!existing) rejectSpacedTagName(name)
    return existing
  }
  if (blockType === 'page' && typeof content === 'string') {
    const holder = pageNameHolder(content, spaceId)
    if (holder?.by === 'alias') throw pageNameRefusal(holder, content)
    // A new page under `Tag/` is its tag's to make (`create_tag_page`).
    if (holder === null && tagOfPageTitle(content) !== null) throw reservedTagPageTitle(content)
    return holder ? blocks.get(holder.id) : undefined
  }
  return undefined
}

/**
 * A block's `page_id` is the ROOT page of the parent chain, not the
 * immediate parent: a page is its own, a page parent's child takes the parent,
 * and a content parent's child takes the parent's own `page_id`.
 */
function createdPageId(
  blockType: string,
  id: string,
  parentId: string | null,
  parent: Record<string, unknown> | null | undefined,
): string | null {
  if (blockType === 'page') return id
  if (parent == null) return null
  return parent['block_type'] === 'page' ? parentId : ((parent['page_id'] as string | null) ?? null)
}

/**
 * `validate_move_in_tx` (`move_ops.rs`), in its order: self-parent, block
 * liveness, parent liveness and kind, cycle, depth cap. Both walks stop at the
 * backend's `depth < 100` bound.
 */
function validateMove(blockId: string, newParentId: string | null): void {
  if (newParentId === blockId) {
    throw invalidOperationRejection(`block '${blockId}' cannot be its own parent`)
  }
  const b = blocks.get(blockId)
  if (!b || b['deleted_at'] != null) {
    throw notFoundRejection(`block '${blockId}' (not found or deleted)`)
  }
  if (newParentId == null) return
  const parent = blocks.get(newParentId)
  if (!parent || parent['deleted_at'] != null) {
    throw notFoundRejection(`parent block '${newParentId}'`)
  }
  // The tag view is read-only.
  if (parent['block_type'] === 'tag') {
    throw validationRejection(
      `cannot move a block under tag '${newParentId}': the tag view is read-only`,
    )
  }
  // The new parent, then its ancestors: the last one's index is the parent's depth.
  const ancestors = [newParentId]
  let row: Record<string, unknown> | undefined = parent
  while (row && row['parent_id'] != null && ancestors.length <= 100) {
    const up = row['parent_id'] as string
    ancestors.push(up)
    row = blocks.get(up)
  }
  if (ancestors.includes(blockId)) {
    throw appErrorRejection({
      kind: 'validation',
      code: 'MoveUnderItself',
      message: 'cycle detected',
    })
  }
  let subtreeDepth = 0
  for (let level = [blockId]; subtreeDepth < 100; subtreeDepth++) {
    const ids = new Set(level)
    level = [...blocks.values()]
      .filter((c) => ids.has(c['parent_id'] as string) && c['deleted_at'] == null)
      .map((c) => c['id'] as string)
    if (level.length === 0) break
  }
  if (ancestors.length + subtreeDepth > MAX_BLOCK_DEPTH) {
    throw appErrorRejection({
      kind: 'validation',
      code: 'MoveTooDeep',
      message: `maximum nesting depth of ${MAX_BLOCK_DEPTH} exceeded`,
    })
  }
}

/** The live content block a paste is made at. */
function pasteAnchor(anchorId: string): Record<string, unknown> {
  const anchor = blocks.get(anchorId)
  if (!anchor) throw notFoundRejection(`block '${anchorId}' does not exist`)
  if (anchor['deleted_at'] != null) {
    throw validationRejection(`block '${anchorId}' has been soft-deleted`)
  }
  if (anchor['block_type'] !== 'content') {
    throw validationRejection(
      `can only paste after a content block, not a '${String(anchor['block_type'])}'`,
    )
  }
  return anchor
}

/** Write the pasted blocks from `firstSlot` on, the first `intoAnchor` when it joins it. */
function writePasted(
  anchor: Record<string, unknown>,
  planned: readonly PlannedPaste[],
  contents: readonly string[],
  intoAnchor: boolean,
  firstSlot: number,
  opRefs: OpRefs,
): Record<string, unknown>[] {
  const anchorId = anchor['id'] as string
  const parentId = (anchor['parent_id'] as string | null) ?? null
  const pageId = (anchor['page_id'] as string | null) ?? null
  const out: Record<string, unknown>[] = []
  const open: Array<{ depth: number; id: string }> = []
  let topLevel = 0
  for (const [i, block] of planned.entries()) {
    const content = contents[i] as string
    if (i === 0 && intoAnchor) {
      const op = pushOp('edit_block', {
        block_id: anchorId,
        to_text: content,
        from_text: anchor['content'],
      })
      const linked = linkedTargets(anchor)
      anchor['content'] = content
      indexLinks(anchor, linked)
      opRefs.push({ device_id: op.device_id, seq: op.seq })
      writePastedMarks(anchorId, anchor, block, opRefs)
      out.push(anchor)
      open.push({ depth: block.depth, id: anchorId })
      continue
    }
    while ((open.at(-1)?.depth ?? -1) >= block.depth) open.pop()
    const parent = open.at(-1)
    const row = parent
      ? pasteRow(block, content, parent.id, pageId, Number.MAX_SAFE_INTEGER, opRefs)
      : pasteRow(block, content, parentId, pageId, firstSlot + topLevel++, opRefs)
    open.push({ depth: block.depth, id: row['id'] as string })
    out.push(row)
  }
  return out
}

export const blocksHandlers = {
  // Mirrors `list_blocks_inner`'s DISPATCH CHAIN, not a conjunction of
  // filters: exactly one branch runs, and each brings its own `ORDER BY` and
  // therefore its own keyset (see the header block above). Branch precedence is
  // the backend's `if / else if` order.
  //
  // KNOWN GAP (pre-existing): `list_blocks_inner` REJECTS a request carrying
  // more than one exclusive filter (`conflicting filters: only one of parent_id,
  // block_type, tag_id, agenda_date, agenda_date_start+end may be set`). The
  // mock still answers such a request, from the highest-precedence branch — so
  // it is permissive where the backend is strict, and a caller that sends two
  // filters gets rows here and an error in production; the fix is a
  // `filter_count > 1` guard ahead of the chain.
  list_blocks: (args) => {
    const a = args as Record<string, unknown>
    // Every list_blocks query param now nests under the
    // single `request` DTO (the agenda knobs flatten in as `date` /
    // `dateRange` / `source`); `scope` stays a separate top-level arg.
    const req = (a['request'] as Record<string, unknown>) ?? a
    const spaceId = readActiveSpaceScope('list_blocks', a)
    const limit = listBlocksLimit(req['limit'])
    const cursor = req['cursor'] as unknown
    const active = [...blocks.values()].filter((b) => !(b['deleted_at'] as string | null))
    const source = (req['source'] as string | null) ?? null

    // `exclude_todo_states` is a predicate on `pagination::list_agenda`
    // ALONE; `list_blocks_inner` rejects it on every other branch rather than
    // dropping it, because a filter the caller believes is applied but is not
    // answers the wrong SET. Checked AHEAD of the dispatch chain, where the
    // backend checks it, so the rejection does not depend on which branch the
    // request would have taken.
    const excludeTodoStates = (req['excludeTodoStates'] as string[] | null | undefined) ?? []
    if (excludeTodoStates.length > 0 && req['date'] == null) {
      throw validationRejection('exclude_todo_states applies to the `date` agenda filter only')
    }

    // `has_agenda_range` — the backend treats the range as present only when
    // BOTH ends are, and rejects a half-open one; the FE DTO carries them as a
    // single `{ start, end }` object, so presence of the object IS both ends.
    const range = (req['dateRange'] as { start: string; end: string } | null | undefined) ?? null
    if (range != null) {
      // `list_agenda_range` — `ORDER BY ac.date ASC, b.id ASC`.
      const dateOf = new Map<Record<string, unknown>, string>()
      const items = active.filter((b) => {
        if (ownerSpaceOf(b) !== spaceId) return false
        const date = agendaRangeDate(b, range, source)
        if (date === null) return false
        dateOf.set(b, date)
        return true
      })
      return paginateKeyset(
        items,
        (b) => [dateOf.get(b) ?? '', (b['id'] as string) ?? ''],
        limit,
        cursor,
        null,
        // `list_agenda_range` stashes its `ac.date` in the backend `Cursor`'s
        // `deleted_at` slot (`src-tauri/agaric-store/src/pagination/agenda.rs`'s
        // `Cursor::for_id_and_deleted_at`) — a documented slot REUSE, not a
        // tombstone.
        ['deleted_at'],
      )
    }

    const date = (req['date'] as string | null | undefined) ?? null
    if (date != null) {
      // `list_agenda` — `ORDER BY b.id ASC`.
      const items = active.filter((b) => {
        if (ownerSpaceOf(b) !== spaceId) return false
        const onDate =
          source === 'column:due_date'
            ? b['due_date'] === date
            : source === 'column:scheduled_date'
              ? b['scheduled_date'] === date
              : b['due_date'] === date || b['scheduled_date'] === date
        if (!onDate) return false
        // `b.todo_state IS NULL OR b.todo_state NOT IN (…)` — a block carrying
        // an agenda date but no state survives the exclusion.
        const todoState = (b['todo_state'] as string | null) ?? null
        return todoState === null || !excludeTodoStates.includes(todoState)
      })
      // `list_agenda` mints `Cursor::for_id` — the id alone.
      return paginateKeyset(items, idKey, limit, cursor, null, [])
    }

    const tagId = (req['tagId'] as string | null | undefined) ?? null
    if (tagId != null) {
      // `list_by_tag` — `ORDER BY bt.block_id ASC`, and `bt.block_id` is the
      // join key, so it is `b.id` under another name.
      const items = active.filter(
        (b) =>
          ownerSpaceOf(b) === spaceId && (blockTags.get(b['id'] as string)?.has(tagId) ?? false),
      )
      // `list_by_tag` mints `Cursor::for_id`.
      return paginateKeyset(items, idKey, limit, cursor, null, [])
    }

    const blockType = (req['blockType'] as string | null | undefined) ?? null
    if (blockType != null) {
      // `list_by_type` — `ORDER BY id ASC`, and the ONE branch that answers a
      // `total_count`: `list_blocks_inner` overwrites `build_page_response`'s
      // `None` with `count_blocks_by_type`, which counts every match under the
      // SAME predicates as the row fetch, independent of the page.
      //
      // `list_by_type` and `count_blocks_by_type` leave a saved view out of
      // both the rows and the count.
      const items = active.filter(
        (b) => b['block_type'] === blockType && ownerSpaceOf(b) === spaceId && !isSavedViewPage(b),
      )
      // `list_by_type` mints `Cursor::for_id`.
      return paginateKeyset(items, idKey, limit, cursor, items.length, [])
    }

    // `list_children` — `WHERE parent_id IS ?1`, i.e. an ABSENT or NULL
    // `parentId` selects the ROOT blocks, NOT "every block". The old
    // truthiness test (`if (req['parentId'])`) read null/absent as "no parent
    // filter" and returned the whole active set; once the default limit landed
    // that became the first 50 of every active block, so a `listBlocks({})` in
    // the mock answered a wrong TRUNCATED superset. `?? null` is the whole fix:
    // the branch always filters, on `null` when no parent was named.
    const parentId = (req['parentId'] as string | null | undefined) ?? null
    const items = active.filter(
      (b) =>
        ((b['parent_id'] as string | null) ?? null) === parentId && ownerSpaceOf(b) === spaceId,
    )
    // `list_children` mints `Cursor::for_id_and_position` — the ONE branch
    // whose keyset leads on a column other than the id.
    return paginateKeyset(items, positionThenIdKey, limit, cursor, null, ['position'])
  },

  // Paginate the trash ROOTS of one space. Mirrors `pagination::list_trash`:
  // a tombstone is a root when it has no parent or its parent was deleted in a
  // DIFFERENT cohort (`NOT EXISTS (parent p WHERE p.deleted_at = b.deleted_at)`),
  // so a cascade lists once, under its root, while a child deleted on its own
  // before its parent keeps its own row. Ordered `deleted_at DESC, id
  // ASC` on a `{deleted_at, id}` keyset.
  list_trash: (args) => {
    const a = (args ?? {}) as Record<string, unknown>
    const spaceId = readActiveSpaceScope('list_trash', a)
    const limit = listBlocksLimit(a['limit'])
    const roots = [...blocks.values()].filter(
      (b) =>
        isTrashRoot(b) && ownerSpaceOf(b) === spaceId && (a['includeEmpty'] || holdsSomething(b)),
    )
    return paginateKeyset(
      roots,
      // The backend's `Cursor.deleted_at` is a String holding the epoch ms; at
      // 13 digits, string order is numeric order.
      (b) => [String(b['deleted_at']), String(b['id'])],
      limit,
      a['cursor'],
      null,
      ['deleted_at'],
      compareTrashKeys,
    )
  },

  // Mirrors `pagination::search_trash`: `list_trash`'s order and keyset.
  search_trash: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = readActiveSpaceScope('search_trash', a)
    const limit = listBlocksLimit(a['limit'])
    const query = (a['query'] as string).trim()
    const found = [...blocks.values()].flatMap((b) => {
      if (!isTrashRoot(b) || ownerSpaceOf(b) !== spaceId) return []
      const match = trashMatch(b, query)
      return match === null ? [] : [{ ...b, ...match }]
    })
    return paginateKeyset(
      found,
      (b) => [String(b['deleted_at']), String(b['id'])],
      limit,
      a['cursor'],
      found.length,
      ['deleted_at'],
      compareTrashKeys,
    )
  },

  create_block: (args) => {
    const a = args as Record<string, unknown>
    const blockType = a['blockType'] as string
    // Honor a client-supplied ULID verbatim, else mint one. A
    // colliding id is refused below, as `resolve_block_id_in_tx` refuses it.
    const clientId = a['blockId'] as string | null | undefined
    const id = clientId ?? fakeId()
    const parentId = (a['parentId'] as string) ?? null
    // `scope: SpaceScope` mirrors the backend
    // `create_block_inner_with_space` semantics: a new page or tag is
    // stamped with `space = ?space_id` so subsequent space-filtered queries
    // (backlink counts, alias resolution, etc.) recognise it as belonging to
    // that space.
    const spaceId = readActiveSpaceScope('create_block', a)
    const createParent = parentId != null ? blocks.get(parentId) : null
    assertCreateParent(parentId, createParent, blockType, a['content'])
    const existing = existingNamedBlock(blockType, a['content'], spaceId)
    if (existing) {
      return {
        ...existing,
        id: existing['id'] as string,
        op_refs: [] as { device_id: string; seq: number }[],
      }
    }
    // `resolve_block_id_in_tx`: a client id already in `blocks`, live or not.
    if (clientId != null && blocks.has(clientId)) {
      throw appErrorRejection({
        kind: 'conflict',
        message: `block id '${clientId}' already exists`,
      })
    }
    // A page or tag created at the root of an active space: the backend stamps
    // the space in the same transaction (`create_page_in_space_inner`,
    // `create_tag_in_space_inner`) and projects the block as its own page.
    const scopedRoot = parentId === null && (blockType === 'page' || blockType === 'tag')
    const createPageId = scopedRoot ? id : createdPageId(blockType, id, parentId, createParent)
    const row = {
      id,
      block_type: blockType,
      content: (a['content'] as string) ?? null,
      parent_id: parentId,
      page_id: createPageId,
      // Position is the dense 1-based rank assigned by the renumber pass.
      position: 0,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      // The backend also stamps a non-page block with its page's space, in the
      // same transaction; the mock stamps a page or tag only, so a reader that
      // can meet a block created here falls back to `ownerSpaceOf`.
      space_id: blockType === 'page' || blockType === 'tag' ? spaceId : null,
    }
    blocks.set(id, row)
    // `index` is a 0-based sibling slot; null appends (at the
    // parent's live-child count). Insert at the slot and renumber the sibling
    // group to dense 1-based positions.
    const rawIndex = a['index'] as number | null | undefined
    insertAtSlotAndRenumber(parentId, id, rawIndex == null ? appendSlot(parentId, id) : rawIndex)
    const position = row['position'] as number
    indexLinks(row, new Map())
    const op = pushOp('create_block', {
      block_id: id,
      content: row.content,
      parent_id: parentId,
      block_type: row.block_type,
      position,
      ...(row.space_id === null ? {} : { space_id: row.space_id }),
    })
    // `WithOps<BlockRow>`: echo the appended op's ref so FE tests
    // exercise undo-ref capture. Spread copy: the stored block row must not
    // grow an `op_refs` field (list_blocks & co. return the stored rows).
    return { ...row, op_refs: [{ device_id: op.device_id, seq: op.seq }] }
  },

  // Atomic batch-create. Mirrors the existing
  // `create_block` mock once per input spec, plus a `set_property` op
  // per (key, value) pair in the spec's `properties` and `typedProperties`
  // maps. The real backend wraps the whole batch in one IMMEDIATE
  // transaction; the mock has no rollback, so every refusal it models is
  // checked before the first write. Returns the created BlockRows in
  // INPUT ORDER so callers can map template-line index → block id, plus
  // one op ref per appended op in append order.
  create_blocks_batch: (args) => {
    const a = args as Record<string, unknown>
    const specs = (a['specs'] as Array<Record<string, unknown>>) ?? []
    if (specs.length === 0) {
      throw validationRejection('specs list cannot be empty')
    }
    specs.forEach(assertBatchSpec)
    // `resolve_block_id_in_tx`, per spec: a client id a block holds, live or
    // not, or an earlier spec took, rolls the whole batch back.
    const taken = new Set<string>()
    for (const spec of specs) {
      const clientId = (spec['blockId'] as string | null | undefined) ?? null
      if (clientId === null) continue
      if (blocks.has(clientId) || taken.has(clientId)) {
        throw appErrorRejection({
          kind: 'conflict',
          message: `block id '${clientId}' already exists`,
        })
      }
      taken.add(clientId)
    }
    const out: Record<string, unknown>[] = []
    const opRefs: Array<{ device_id: string; seq: number }> = []
    for (const spec of specs) {
      const id = (spec['blockId'] as string | null | undefined) ?? fakeId()
      const parentId = batchParentId(spec, out)
      const specPosition = spec['position'] as number | undefined
      const blockType = spec['blockType'] as string
      // Root-page `page_id` resolution (see `create_block` above): use
      // the parent's own `page_id`, not the immediate parent id.
      const batchParent = parentId != null ? blocks.get(parentId) : null
      const batchPageId =
        blockType === 'page'
          ? id
          : batchParent == null
            ? null
            : batchParent['block_type'] === 'page'
              ? parentId
              : ((batchParent['page_id'] as string | null) ?? null)
      const row: Record<string, unknown> = {
        id,
        block_type: blockType,
        content: (spec['content'] as string) ?? null,
        parent_id: parentId,
        page_id: batchPageId,
        // Assigned by the renumber pass below, exactly as the
        // single-block `create_block` does.
        position: 0,
        deleted_at: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      }
      blocks.set(id, row)
      indexLinks(row, new Map())
      // A spec's `position` is the 1-BASED wire rank, so it
      // converts to the 0-based slot this helper takes; absent, the spec
      // appends. Assigning `siblings.length` directly without renumbering would
      // read the 0-based slot as if it were the rank: every appended block would
      // land one short of the backend's position, and the sibling group would be
      // left un-renumbered for the next writer to inherit.
      insertAtSlotAndRenumber(
        parentId,
        id,
        specPosition == null ? appendSlot(parentId, id) : specPosition - 1,
      )
      const position = row['position'] as number
      const createOp = pushOp('create_block', {
        block_id: id,
        content: row['content'],
        parent_id: parentId,
        block_type: blockType,
        position,
      })
      opRefs.push({ device_id: createOp.device_id, seq: createOp.seq })
      // Apply any per-spec properties (mirrors `set_property_in_tx`
      // dispatch — reserved keys land on the block row, others go to
      // the properties map).
      const props = (spec['properties'] as Record<string, string> | undefined) ?? {}
      for (const [key, value] of Object.entries(props)) {
        // Reserved keys landing on the block row are still subject to
        // the backend's reserved-value validation (todo_state/priority
        // membership, non-empty dates); mirror it here so a bad create-time
        // property fails rather than writing a raw value to the column.
        if (BATCH_RESERVED_CHANNEL[key] !== undefined) {
          row[key] = value
        } else {
          if (!properties.has(id)) properties.set(id, new Map())
          properties.get(id)?.set(key, {
            block_id: id,
            key,
            value_text: value,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          })
        }
        const propOp = pushOp('set_property', {
          block_id: id,
          key,
          value_text: value,
          value_number: null,
          value_date: null,
          value_ref: null,
        })
        opRefs.push({ device_id: propOp.device_id, seq: propOp.seq })
      }
      opRefs.push(...writeBatchTypedProperties(id, spec))
      out.push(row)
    }
    return { blocks: out, op_refs: opRefs }
  },

  // Copy a content block and its content subtree right after
  // the original: rows, not markdown, so a multi-line block stays one block and
  // the copy keeps its task columns and properties. Returns every created row,
  // root first, then its descendants in pre-order. The refusals mirror
  // `verify_active_in_tx`: an unknown id is `not_found`, a trashed one
  // `validation`.
  duplicate_block: (args) => {
    const blockId = (args as Record<string, unknown>)['blockId'] as string
    const src = blocks.get(blockId)
    if (!src) throw notFoundRejection(`block '${blockId}' does not exist`)
    if (src['deleted_at'] != null) {
      throw validationRejection(`block '${blockId}' has been soft-deleted`)
    }
    if (src['block_type'] !== 'content') {
      throw validationRejection(
        `only a content block can be duplicated, not a '${String(src['block_type'])}'`,
      )
    }
    const parentId = (src['parent_id'] as string | null) ?? null
    const liveSiblings = [...blocks.values()]
      .filter((b) => (b['parent_id'] ?? null) === parentId && b['deleted_at'] == null)
      .toSorted(comparePositionThenId)
    const rootSlot = liveSiblings.findIndex((b) => b['id'] === blockId) + 1
    const opRefs: OpRefs = []
    const copyIdOf = new Map<string, string>()
    const out: Record<string, unknown>[] = []
    const sources = duplicateSubtree(blockId)
    const filesOf = new Map(sources.map(({ id }) => [id, filesToCopy(id as string)]))
    const files = [...filesOf.values()].flat()
    for (const source of sources) {
      const isRoot = source['id'] === blockId
      const copy = duplicateRow(
        { ...source, content: namingCopies((source['content'] as string | null) ?? '', files) },
        isRoot ? parentId : (copyIdOf.get(source['parent_id'] as string) ?? null),
        isRoot ? rootSlot : Number.MAX_SAFE_INTEGER,
        opRefs,
      )
      copyIdOf.set(source['id'] as string, copy['id'] as string)
      out.push(copy)
    }
    for (const source of sources) {
      const copyId = copyIdOf.get(source['id'] as string) as string
      const highlight = properties.get(copyId)?.get('pdf_attachment')
      const file = files.find((one) => one.source['id'] === highlight?.['value_text'])
      if (highlight && file) highlight['value_text'] = file.id
      attachCopies(copyId, filesOf.get(source['id']) ?? [], opRefs)
    }
    return { blocks: out, op_refs: opRefs }
  },

  // Paste clipboard text (an HTML paste's too, written as Document text)
  // right after the anchor: the k-th top-level block at the anchor's slot + 1 + k, deeper ones
  // under the block the outline nests them in. Returns the created rows in document order. With a
  // `splice` `landingOf` says where they go: into the anchor's text or the place of an empty one,
  // which then becomes the first block (one `edit_block`), the first block's children following its
  // own, and is returned first; else above or below it. `cut` blocks still in the Trash are moved
  // here instead (`moveCutBlocks`).
  // `[[Title]]` / `#tag` names resolve in the anchor's space through `resolveInboundNames`,
  // the created pages and tags reported ahead of the content rows as the backend does; with no
  // space every name stays text. Text reads as the backend reads it (`plannedFromText`): a
  // list marker is the row's `listStyle` (`-` and `*` a bullet, `N.` numbered, `+` none), and a
  // checkbox after it its `todo_state`. The backend also reads
  // property lines (keeping a value a definition refuses as text, named in the reply's `warnings`),
  // stamps a task, and refuses an over-deep or oversized paste; the mock models none of that, so
  // its `warnings` holds only the text reader's (`readPastedText`), and tests must not rely on it
  // for the rest.
  paste_blocks: allOrNothing((args) => {
    const a = args as Record<string, unknown>
    const anchorId = a['anchorBlockId'] as string
    const input = a['input'] as PasteInput
    const splice = (a['splice'] as PasteSplice | null | undefined) ?? null
    const anchor = pasteAnchor(anchorId)
    const { planned: parsed, warnings } = plannedFromText(input)
    if (parsed.length === 0) throw validationRejection('nothing to paste')
    const whole = input.kind === 'blocks' && (input.cut.length > 0 || parsed.length === 1)
    const landing = landingOf(parsed, splice, whole)
    const planned = splice && landing === 'inText' ? joinSplice(parsed, splice) : parsed
    const parentId = (anchor['parent_id'] as string | null) ?? null
    const slot = liveChildren(parentId).findIndex((b) => b['id'] === anchorId)
    const opRefs: OpRefs = []
    const out: Record<string, unknown>[] = []
    const intoAnchor = landing === 'inText' || landing === 'inPlace'
    const moves = input.kind === 'blocks' && input.cut.length > 0
    const staysBelow = landing === 'inPlace' && moves && liveChildren(anchorId).length > 0
    if ((!intoAnchor || staysBelow) && splice?.remaining != null) {
      const edit = blocksHandlers.edit_block({ blockId: anchorId, toText: splice.remaining })
      opRefs.push(...edit.op_refs)
    }
    if (input.kind === 'blocks') {
      const moved = moveCutBlocks(input.cut, anchor, landing)
      if (moved !== null) {
        return { blocks: moved.blocks, warnings: [], op_refs: [...opRefs, ...moved.op_refs] }
      }
    }
    const firstSlot = landing === 'above' ? slot : slot + 1
    const spaceId = (anchor['space_id'] as string | null) ?? ownerSpaceOf(anchor)
    let contents = planned.map((block) => block.content)
    if (spaceId !== null) {
      const names = resolveInboundNames(contents, spaceId, opRefs)
      contents = names.contents
      out.push(...names.created)
    }
    const written = writePasted(anchor, planned, contents, intoAnchor, firstSlot, opRefs)
    for (const [i, row] of written.entries()) {
      attachCopies(row['id'] as string, planned[i]?.files ?? [], opRefs)
    }
    out.push(...written)
    return { blocks: out, warnings, op_refs: opRefs }
  }),

  // ---------------------------------------------------------------------------
  // Spaces
  // ---------------------------------------------------------------------------

  edit_block: allOrNothing((args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const b = blocks.get(blockId)
    // `edit_block_in_tx` reads the live row only.
    if (!b || b['deleted_at'] != null) {
      throw notFoundRejection(`block '${blockId}' (not found or deleted)`)
    }
    const oldContent = b['content'] as string | null
    const toText = rebasedOnto(
      oldContent ?? '',
      a['baseText'] as string | null | undefined,
      a['toText'] as string,
    )
    // `tag_path_rename`, then the block's own write, then its partner's.
    const partner = tagPathRename(b, oldContent ?? '', toText)
    const op = writeEdit(b, toText)
    const opRefs = [{ device_id: op.device_id, seq: op.seq }]
    if (partner !== null) {
      let partnerOp: MockOpLogEntry
      try {
        partnerOp = writeEdit(partner.partner, partner.name)
      } catch (err) {
        throw takenByAnother(err)
      }
      opRefs.push({ device_id: partnerOp.device_id, seq: partnerOp.seq })
    }
    // `WithOps<BlockRow>` (spread copy — see create_block).
    return { ...b, op_refs: opRefs }
  }),

  // Single-op soft-delete cascade, mirroring the backend's
  // `project_delete_block_to_sql` / `descendants_cte_active`. Tombstone the
  // target AND its whole ACTIVE descendant subtree, stamping the SAME
  // `deleted_at` cohort marker on every block actually tombstoned. The
  // recursive walk only descends into children whose `deleted_at` is NULL
  // (active), so an already-deleted descendant — and the subtree beneath it —
  // is left untouched, exactly like the SQL CTE's `b.deleted_at IS NULL` arm.
  // `descendants_affected` mirrors the backend's `rows_affected()` from the
  // `descendants_cte_active` UPDATE, whose `descendants` CTE includes the SEED
  // (target) at depth 0. So the count is the TOTAL number of rows tombstoned —
  // target INCLUDED — not just the strict descendants. (The field name is the
  // backend's; its value is target-inclusive, as the
  // `snapshot_delete_block_response` fixture proves: a lone block delete
  // returns `descendants_affected: 1`.)
  //
  // The walk itself now lives in `@/lib/tauri-mock/cohort` so the
  // undo/revert paths reverse a delete through the SAME cohort definition
  // instead of clearing the target row alone.
  delete_block: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    // `verify_deletable_in_tx`.
    const target = blocks.get(blockId)
    if (!target) throw notFoundRejection(`block '${blockId}'`)
    if (target['deleted_at'] != null) {
      throw invalidOperationRejection(`block '${blockId}' is already deleted`)
    }
    // A space's saved views go first, each its own delete.
    const swept = savedViewsOfSpace(blockId).map((viewId) => {
      const viewCohort = deleteCohort(blocks, viewId, nextCohortMarker())
      return { cohort: viewCohort, op: pushOp('delete_block', { block_id: viewId }) }
    })
    const now = nextCohortMarker()
    // The response lists the seed's own cohort, then each swept view's.
    const cohort = [...deleteCohort(blocks, blockId, now), ...swept.flatMap((view) => view.cohort)]
    const op = pushOp('delete_block', { block_id: blockId })
    // The PAGE members of the cohort the walk just tombstoned. The
    // walk does NOT stop at a nested page, exactly as the backend cascade does
    // not (`collect_subtree_ids_unbounded` filters on `deleted_at` and depth,
    // never on `block_type`), so a deleted page's nested pages are in here
    // alongside the seed. A mock that returned only the seed would let the
    // `[[` picker's stale-cache bug pass in the mock backend — the same trap
    // the batch handler's list closes below.
    const affectedPageIds = cohort.filter((id) => blocks.get(id)?.['block_type'] === 'page')
    // `WithOps<DeleteResponse>`.
    return {
      block_id: blockId,
      deleted_at: now,
      descendants_affected: cohort.length,
      affected_page_ids: affectedPageIds,
      op_refs: [...swept.map((view) => view.op), op].map(({ device_id, seq }) => ({
        device_id,
        seq,
      })),
    }
  },

  // Batch soft-delete (mirror of `delete_block`'s
  // cascade). The backend version walks descendants via a recursive
  // CTE seeded from every root; here we approximate that by walking
  // the live `blocks` map per root once (covers the same set without
  // SQL). Already-deleted / missing ids are silently skipped to
  // mirror the backend's lenient policy. One `delete_block` op_log
  // entry per RESOLVED root (matches the real backend's shape).
  delete_blocks_by_ids: (args) => {
    const a = args as Record<string, unknown>
    const inputIds = (a['blockIds'] as string[]) ?? []
    if (inputIds.length === 0) {
      throw validationRejection('block_ids list cannot be empty')
    }
    // The same monotonic marker `delete_block` mints: `list_trash` orders on
    // it, and two deletes in one millisecond must not share it.
    const now = nextCohortMarker()
    // Resolve live roots (skip missing or already-deleted).
    const liveRoots = inputIds.filter((id) => {
      const b = blocks.get(id)
      return b && !b['deleted_at']
    })
    // BFS from every root, soft-delete every reachable descendant whose
    // `deleted_at` is currently NULL.
    //
    // The walk does NOT stop at a nested page, exactly as the backend
    // cascade does not (`collect_subtree_ids_unbounded` filters on
    // `deleted_at` and depth, never on `block_type`). The PAGE members of the
    // cohort are collected as they are tombstoned so the reply can carry
    // `affected_page_ids`; a mock that returned only the roots there would let
    // the `[[` picker's stale-cache bug pass in the mock backend.
    let count = 0
    const affectedPageIds: string[] = []
    const stack: string[] = [...liveRoots]
    const seen = new Set<string>()
    while (stack.length > 0) {
      const id = stack.pop()
      if (id == null) break
      if (seen.has(id)) continue
      seen.add(id)
      const b = blocks.get(id)
      if (!b || b['deleted_at']) continue
      b['deleted_at'] = now
      count++
      if (b['block_type'] === 'page') affectedPageIds.push(id)
      for (const child of blocks.values()) {
        if (child['parent_id'] === id && !child['deleted_at'] && !seen.has(child['id'] as string)) {
          stack.push(child['id'] as string)
        }
      }
    }
    // Append one delete_block op per resolved root (NOT per descendant)
    // — mirrors the backend's op_log shape.
    const opRefs = liveRoots.map((root) => {
      const { device_id, seq } = pushOp('delete_block', { block_id: root })
      return { device_id, seq }
    })
    // `WithOps<BatchDeleteResponse>`, not a bare count.
    return {
      deleted_count: count,
      affected_page_ids: affectedPageIds,
      deleted_at: liveRoots.length === 0 ? null : now,
      op_refs: opRefs,
    }
  },

  // Single-op cohort restore, mirroring the backend's
  // `project_restore_block_to_sql` / `descendants_cte_cohort`. Restore the
  // target AND only the descendants that share the target's `deleted_at`
  // cohort marker (`deleted_at_ref`), reached via a CONTIGUOUS same-cohort
  // walk from the seed. The recursive arm only descends into a child whose
  // `deleted_at` equals the seed's `deleted_at`, so the walk stops at the
  // first boundary block of a DIFFERENT cohort (e.g. an independently-deleted
  // nested subtree) — leaving that descendant deleted, exactly like the SQL
  // cohort CTE. `restored_count` is the number of blocks actually restored.
  //
  // The walk itself now lives in `@/lib/tauri-mock/cohort`, shared with
  // the undo/revert reversal of a `delete_block`.
  restore_block: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    // `restore_block_inner`'s guards, less its `deleted_at_ref` match: the mock's
    // cohort marker is not the backend's timestamp.
    const target = blocks.get(blockId)
    if (!target) throw notFoundRejection(`block '${blockId}'`)
    if (target['deleted_at'] == null) {
      throw invalidOperationRejection(`block '${blockId}' is not deleted`)
    }
    const restoredCount = restoreRefusingDuplicateNames(() => restoreCohort(blocks, blockId))
    const op = pushOp('restore_block', { block_id: blockId })
    // `WithOps<RestoreResponse>`.
    return {
      block_id: blockId,
      restored_count: restoredCount,
      op_refs: [{ device_id: op.device_id, seq: op.seq }],
    }
  },

  // Physically erase the ENTIRE subtree, mirroring the backend's
  // `purge_block_inner` → `descendants_cte_purge!()` + `purge_subtree_tables`.
  // The purge CTE has NO `deleted_at` filter, so it sweeps every descendant —
  // active OR tombstoned — and physically deletes each block PLUS its
  // satellite rows (`block_properties`, `block_tags`, …). The old handler only
  // removed the single target from `blocks`, leaking the descendant subtree
  // and every satellite (the same cleanup `purge_blocks_by_ids` already does
  // per id, but WITHOUT the descendant cascade).
  purge_block: (args) => {
    const a = args as Record<string, unknown>
    const rootId = a['blockId'] as string
    // Soft-delete guard, mirroring `purge_block_inner`
    // (`crud.rs`): a missing block is `NotFound`, and a LIVE (not
    // soft-deleted) block is rejected with `InvalidOperation` rather than
    // purged silently. The FE only ever purges from Trash, but the mock must
    // enforce the same contract so a stray live-block purge fails in tests.
    const root = blocks.get(rootId)
    if (!root) throw notFoundRejection(`block '${rootId}'`)
    if (!root['deleted_at']) {
      throw invalidOperationRejection(`block '${rootId}' must be soft-deleted before purging`)
    }
    const { cohort, maxDepth } = collectPurgeCohort([rootId])
    // Depth-cap guard, mirroring the backend purge's `MAX(depth) >= 99`
    // check: refuse a subtree so deep the backend cascade would saturate the
    // depth-100 cap and strand descendants. Same `validation` kind + message
    // text as the backend.
    if (maxDepth >= PURGE_DEPTH_SATURATION) {
      throw validationRejection(
        `a selected block's subtree is too deep to purge (>=99 levels); ` +
          `the recursive cascade would hit the depth-100 cap and leave ` +
          `descendants below depth 100 dangling. Purge in chunks instead.`,
      )
    }
    const payload = purgePayload(rootId)
    // Physically delete every block in the cohort plus its FULL satellite state
    // (blocks, block_properties, block_tags incl. tag_id side, block_tag_refs,
    // attachments + bytes, page_aliases).
    pushOp('purge_block', payload)
    purgeCohortAndSatellites(cohort)
    return { block_id: rootId, purged_count: cohort.length }
  },

  // Single-IPC batch restore. Restores each listed root's full delete cohort
  // and revives the tombstoned ancestor chain above it — the same
  // `restoreCohort` the single-block handler runs — and pushes one
  // `restore_block` op per restored root. A missing id is skipped; a LIVE one
  // is refused.
  restore_blocks_by_ids: (args) => {
    const a = args as Record<string, unknown>
    const ids = (a['blockIds'] as string[]) ?? []
    if (ids.length === 0) throw validationRejection('block_ids list cannot be empty')
    // A LIVE id is REFUSED, before anything is restored; a MISSING one is
    // skipped. The two are not the same "cannot restore this" case, and the
    // backend splits them the same way its single-block sibling does.
    for (const id of ids) {
      const b = blocks.get(id)
      if (b && !b['deleted_at']) {
        throw invalidOperationRejection(`block '${id}' is not deleted`)
      }
    }
    // Resolve the roots FIRST, as the purge path below does. Restoring one
    // root can revive another listed id through its cohort, and a second pass
    // that re-reads `deleted_at` would then skip that id and append no op for
    // it — where the backend resolves every soft-deleted root up front and
    // appends exactly one op per root, overlap or not.
    const restoreRoots = ids.filter((id) => blocks.get(id)?.['deleted_at'])
    // The SAME cohort restore the single-block handler runs: back down the
    // exact cohort the delete tombstoned, then up the tombstoned ancestor
    // chain. `affected_count` sums the DOWNWARD cohorts only — an ancestor
    // dragged back to keep the row reachable is an effect, not a restore the
    // caller asked for.
    const count = restoreRefusingDuplicateNames(() =>
      restoreRoots.reduce((sum, id) => sum + restoreCohort(blocks, id), 0),
    )
    for (const id of restoreRoots) pushOp('restore_block', { block_id: id })
    return { affected_count: count }
  },

  // Single-IPC batch purge. Iterates the input ids,
  // physically removes each block plus all its related state from the
  // in-memory maps (matches the existing `purge_block` mock's cleanup
  // shape — that one only removed from `blocks`, but the real backend
  // cleans the ~13 dependent tables; we mirror that here for the maps
  // the seed actually tracks: properties, blockTags, attachments,
  // pageAliases). Missing ids are silently skipped; a LIVE id is REFUSED.
  purge_blocks_by_ids: (args) => {
    const a = args as Record<string, unknown>
    const ids = (a['blockIds'] as string[]) ?? []
    // Collect the actually-soft-deleted ids, then run the SAME full
    // satellite cleanup as `purge_block` (uniform across all three purge
    // handlers — block_tags tag_id side, block_tag_refs, attachment bytes).
    //
    // A LIVE id is rejected with `InvalidOperation` and NOTHING is
    // purged, mirroring both `purge_blocks_by_ids_inner` and this file's own
    // `purge_block` handler; the mock must enforce the refusal or a stray
    // live-id batch purge passes in tests. Missing ids stay skipped (nothing to destroy).
    if (ids.length === 0) throw validationRejection('block_ids list cannot be empty')
    const roots: string[] = []
    for (const id of ids) {
      const b = blocks.get(id)
      if (b && !b['deleted_at']) {
        throw invalidOperationRejection(`block '${id}' must be soft-deleted before purging`)
      }
      if (b?.['deleted_at']) roots.push(id)
    }
    // The physical cascade reaches every DESCENDANT of every root, exactly as
    // the single-block purge does — the backend seeds one multi-root CTE from
    // the input list. `affected_count` is that whole cohort, while the op log
    // records one `purge_block` per ROOT; the two numbers differ on purpose.
    const { cohort, maxDepth } = collectPurgeCohort(roots)
    if (maxDepth >= PURGE_DEPTH_SATURATION) {
      throw validationRejection(
        `a selected block's subtree is too deep to purge (>=99 levels); ` +
          `the recursive cascade would hit the depth-100 cap and leave ` +
          `descendants below depth 100 dangling. Purge in chunks instead.`,
      )
    }
    const payloads = roots.map(purgePayload)
    for (const payload of payloads) pushOp('purge_block', payload)
    purgeCohortAndSatellites(cohort)
    return { affected_count: cohort.length }
  },

  /**
   * ACTIVE-only, mirroring the shipped command.
   *
   * `#[tauri::command] get_block` delegates to `get_active_block_inner`
   * (`commands/blocks/queries.rs`), whose SQL is
   * `WHERE id = ? AND deleted_at IS NULL`, so a soft-deleted block is a
   * `NotFound` on the IPC surface — the tombstone-serving twin
   * `get_block_inner` is reserved for internal callers (trash UI, restore /
   * purge / undo, snapshot recovery) and is explicitly documented as forbidden
   * to public read surfaces.
   *
   * It must not serve the tombstone, which would match a permissive reader
   * rather than production.
   */
  get_block: (args) => {
    const a = args as Record<string, unknown>
    const b = blocks.get(a['blockId'] as string)
    if (!b || b['deleted_at'] != null) {
      throw notFoundRejection(`block '${a['blockId'] as string}' not found`)
    }
    // A copy, as over the IPC: a query that reads the row again sees what changed.
    return { ...b }
  },

  batch_resolve: (args) => {
    const a = args as Record<string, unknown>
    const ids = a['ids'] as string[]
    // Honour `scope: SpaceScope`, mirroring the backend's `batch_resolve_inner`
    // space-filter.
    const spaceId = readActiveSpaceScope('batch_resolve', a)
    return ids
      .map((id) => blocks.get(id))
      .filter((b) => b !== undefined && ownerSpaceOf(b) === spaceId)
      .map((b) => ({
        id: b?.['id'] as string,
        title: (b?.['content'] as string | null) ?? null,
        block_type: b?.['block_type'] as string,
        deleted: b?.['deleted_at'] !== null,
        page_id: (b?.['page_id'] as string | null) ?? undefined,
      }))
  },

  move_block: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const newParentId = (a['newParentId'] as string | null) ?? null
    validateMove(blockId, newParentId)
    const b = blocks.get(blockId) as Record<string, unknown>
    const oldParentId = (b['parent_id'] as string | null) ?? null
    // Record `old_position` as the block's 1-based DENSE RANK among its
    // current siblings, NOT its raw stored `position`. The seed stores some
    // positions 0-based (seed.ts `makeBlock(..., 0|1)`) while every renumber
    // (`insertAtSlotAndRenumber`/`renumberSiblings`) and `new_position` are
    // 1-based dense ranks. The undo reverses a move by inserting at slot
    // `old_position - 1`, so a raw seed `position` is off by one and the undo
    // lands the block back where the move put it (a no-op). Concretely: moving
    // the 2nd of two root blocks up read the raw stored `position` of 1 (seeded
    // 0-based) which collided with the renumbered `new_position` of 1, so undo
    // re-inserted at slot 0 = unchanged. Ranking among live siblings makes
    // `old_position` the true 1-based slot the undo must restore to.
    //
    // LIVE-only, though the group is ranked with its tombstones: the undo
    // reads it as a live-sibling slot, as `newIndex` is one, so an
    // all-siblings rank would restore the block one place late for every
    // tombstone before it.
    const oldSiblings = [...blocks.values()]
      .filter(
        (s) => ((s['parent_id'] as string | null) ?? null) === oldParentId && !s['deleted_at'],
      )
      .toSorted((x, y) => {
        const px = (x['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
        const py = (y['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
        if (px !== py) return px - py
        return (x['id'] as string).localeCompare(y['id'] as string)
      })
    const oldPosition = oldSiblings.findIndex((s) => s['id'] === blockId) + 1
    // `newIndex` is a 0-based insertion slot among the target parent's
    // OTHER children. Set the new parent, place the block at the slot, and
    // renumber BOTH the old and new sibling groups to dense 1-based positions
    // (matches the backend's `LoroTree::mov_to` + dense-rank materialization).
    const newIndex = a['newIndex'] as number
    b['parent_id'] = newParentId
    // Compute page_id from new parent (like the real backend)
    if (newParentId) {
      const newParent = blocks.get(newParentId)
      if (newParent) {
        b['page_id'] =
          newParent['block_type'] === 'page'
            ? (newParent['id'] as string)
            : (newParent['page_id'] as string | null)
      }
    } else {
      b['page_id'] = null
    }
    // Refresh the moved subtree's descendants to the new page root
    // (mirrors the Rust backend's descendant `page_id` refresh).
    refreshDescendantPageIds(blockId)
    insertAtSlotAndRenumber(newParentId, blockId, newIndex)
    // Renumber the old sibling group too (the vacated slot collapses). Skip
    // when the parent didn't change — the insert already renumbered it.
    if (oldParentId !== newParentId) renumberSiblings(oldParentId)
    const newPosition = b['position'] as number
    const op = pushOp('move_block', {
      block_id: blockId,
      new_parent_id: newParentId,
      new_position: newPosition,
      old_parent_id: oldParentId,
      old_position: oldPosition,
    })
    // `WithOps<MoveResponse>`. Its `new_position` is the backend's
    // provisional rank, `newIndex + 1` (`index_to_provisional_position`), not
    // the dense rank the block lands on.
    return {
      block_id: blockId,
      new_parent_id: newParentId,
      new_position: newIndex + 1,
      op_refs: [{ device_id: op.device_id, seq: op.seq }],
    }
  },

  // Batched multi-select drag reparent/reorder: the ordered `blockIds` land as ONE
  // contiguous run among `newParentId`'s NON-selected children, at base position
  // `newIndex` (0-based, counted over those). As in `move_blocks_batch_in_tx`,
  // every move is validated before the first, and each is then a `move_block` to
  // the slot before the child the run lands before, so each op records the place
  // its block left once those before it had moved, which the undo restores.
  move_blocks_batch: (args): WithOps<MovedBlocks> => {
    const a = args as Record<string, unknown>
    const blockIds = (a['blockIds'] as string[]) ?? []
    const newParentId = (a['newParentId'] as string | null) ?? null
    const newIndex = (a['newIndex'] as number) ?? 0
    if (blockIds.length === 0) {
      throw validationRejection('block_ids list cannot be empty')
    }
    for (const blockId of blockIds) validateMove(blockId, newParentId)
    const childrenWithout = (moved: readonly string[]) =>
      [...blocks.values()]
        .filter((s) => (s['parent_id'] ?? null) === newParentId && !s['deleted_at'])
        .filter((s) => !moved.includes(s['id'] as string))
        .toSorted(comparePositionThenId)
        .map((s) => s['id'] as string)
    const anchor = childrenWithout(blockIds)[Math.max(0, newIndex)]
    const moved = blockIds.map((blockId) => {
      const others = childrenWithout([blockId])
      const slot = anchor === undefined ? others.length : others.indexOf(anchor)
      return blocksHandlers.move_block({ blockId, newParentId, newIndex: slot })
    })
    return {
      moves: moved.map(({ op_refs: _, ...move }) => move),
      op_refs: moved.flatMap((move) => move.op_refs),
    }
  },

  // ---------------------------------------------------------------------------
  // Tag associations
  // ---------------------------------------------------------------------------

  // #81 / bulk move N blocks to a space via the canonical
  // set_property(space) op. Lenient skip of missing / deleted; returns count moved.
  // All-or-nothing, as the backend's one transaction: a refusal after the
  // writes below puts every row and op back.
  move_blocks_to_space: allOrNothing((args): WithOps<MovedToSpace> => {
    const a = args as Record<string, unknown>
    const inputIds = (a['blockIds'] as string[]) ?? []
    const spaceId = a['spaceId'] as string
    if (inputIds.length === 0) {
      throw validationRejection('block_ids list cannot be empty')
    }
    // `require_live_space_in_tx` runs ONCE, before any per-block write: the
    // target must be a LIVE block flagged `is_space = 'true'`. The per-block
    // leniency below covers a dead BLOCK id, never a bad TARGET.
    if (!isLiveSpace(spaceId)) {
      throw validationRejection(
        `space_id '${spaceId}' does not refer to a live space block (is_space = 'true')`,
      )
    }
    const opsBefore = opLog.length
    // The drops land before the `space` ops, as on the backend.
    dropAcknowledgedLosses(inputIds, spaceId, a['acknowledgedLoss'])
    let moved = 0
    for (const blockId of inputIds) {
      const b = blocks.get(blockId)
      if (!b || b['deleted_at']) continue
      rejectNonSpaceHolder(b)
      // The prior membership, so a revert restores THAT space.
      const fromSpace = (b['space_id'] as string | null | undefined) ?? null
      const fromValue =
        fromSpace === null
          ? null
          : {
              value_text: null,
              value_num: null,
              value_date: null,
              value_ref: fromSpace,
              value_bool: null,
            }
      setPageGroupSpace(blocks, blockId, spaceId)
      pushOp('set_property', {
        block_id: blockId,
        key: 'space',
        value_text: null,
        value_number: null,
        value_date: null,
        value_ref: spaceId,
        from_value: fromValue,
      })
      moved++
    }
    // After the writes, as `reject_taken_names` runs, so two names this
    // move brings into the space see each other.
    for (const blockId of inputIds) {
      const b = blocks.get(blockId)
      if (b && !b['deleted_at']) rejectDuplicateName(b)
    }
    return {
      moved,
      op_refs: opLog.slice(opsBefore).map(({ device_id, seq }) => ({ device_id, seq })),
    }
  }),

  // What a cross-space move would drop (`space-move.ts`).
  preview_space_move: (args) => {
    const a = args as Record<string, unknown>
    return spaceMoveLosses((a['blockIds'] as string[]) ?? [], a['targetSpaceId'] as string)
  },

  list_property_loss_values: (args) => {
    const a = args as Record<string, unknown>
    const limit = pageRequestLimit(a['limit'])
    const rows = spaceMoveLossValues(
      (a['blockIds'] as string[]) ?? [],
      a['targetSpaceId'] as string,
    ).filter((row) => row.key === a['key'])
    return paginateKeyset(rows, (row) => [row['block_id'] as string], limit, a['cursor'], null, [])
  },

  // ---------------------------------------------------------------------------
  // Backlinks & history
  // ---------------------------------------------------------------------------

  count_trash: (args) => {
    // Dedicated count IPC backing the
    // `useTrashCount` badge.  Mirrors the backend's
    // `count_trash_inner`: count the rows `list_trash` lists. The
    // page-owner resolution is the same `COALESCE(page_id, id)` lookup
    // as `count_backlinks_batch` above.
    const a = args as Record<string, unknown>
    const spaceId = readActiveSpaceScope('count_trash', a)
    let count = 0
    for (const b of blocks.values()) {
      if (isTrashRoot(b) && ownerSpaceOf(b) === spaceId && holdsSomething(b)) count++
    }
    return count
  },

  // ---------------------------------------------------------------------------
  // Grouped backlinks + unlinked references
  // ---------------------------------------------------------------------------

  // Mirrors `pagination::trash_descendant_counts`: seeded only from a
  // tombstoned root, following edges that share the root's `deleted_at`, so a
  // count is the root's own cascade COHORT; zero-count roots are omitted. All
  // three were divergences (`trash_descendant_cohort_counts`).
  trash_descendant_counts: (args) => {
    const a = args as Record<string, unknown>
    const rootIds = (a['rootIds'] as string[]) ?? []
    const result: Record<string, number> = {}
    for (const rootId of rootIds) {
      const cohort = blocks.get(rootId)?.['deleted_at'] ?? null
      if (cohort === null) continue
      let count = 0
      const queue: string[] = [rootId]
      const seen = new Set<string>([rootId])
      while (queue.length > 0) {
        const parent = queue.shift() as string
        for (const b of blocks.values()) {
          const id = b['id'] as string
          if (seen.has(id)) continue
          if (b['parent_id'] !== parent) continue
          if (b['deleted_at'] !== cohort) continue
          seen.add(id)
          count++
          queue.push(id)
        }
      }
      if (count > 0) result[rootId] = count
    }
    return result
  },

  // ---------------------------------------------------------------------------
  // First-child-per-parent batch
  //
  // Mirrors `commands/blocks/queries.rs::first_child_for_blocks_inner`:
  // returns a map of `parentId → first BlockRow` ordered by
  // `(COALESCE(position, NULL_POSITION_SENTINEL) ASC, id ASC)`. The mock
  // represents the backend's i64::MAX sentinel with MAX_SAFE_INTEGER so
  // a nullable legacy position sorts after every valid mock position.
  // Soft-deleted children are filtered out so the value is always a live
  // block. Parents with no active children are omitted from the record.
  // ---------------------------------------------------------------------------

  first_child_for_blocks: (args) => {
    const a = args as Record<string, unknown>
    const blockIds = (a['blockIds'] as string[]) ?? []
    const parentSet = new Set(blockIds)
    const result: Record<string, unknown> = {}
    // Group children by parent_id, then pick the first by (position, id).
    const grouped = new Map<string, Record<string, unknown>[]>()
    for (const b of blocks.values()) {
      const parent = b['parent_id'] as string | null | undefined
      if (parent == null) continue
      if (!parentSet.has(parent)) continue
      if (b['deleted_at']) continue
      const bucket = grouped.get(parent) ?? []
      bucket.push(b)
      grouped.set(parent, bucket)
    }
    for (const [parent, children] of grouped) {
      children.sort((x, y) => {
        const px = (x['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
        const py = (y['position'] as number | null) ?? Number.MAX_SAFE_INTEGER
        if (px !== py) return px - py
        const idX = x['id'] as string
        const idY = y['id'] as string
        return idX.localeCompare(idY)
      })
      const first = children[0]
      if (first) result[parent] = first
    }
    return result
  },

  // ---------------------------------------------------------------------------
  // Quick capture
  //
  // Appends the text, read as `paste_blocks` reads it, to today's daily page in
  // the requested space, creating the day first when it is missing — born with
  // the space's journal template, as `createPageInSpace` mirrors.
  // ---------------------------------------------------------------------------

  quick_capture_block: allOrNothing((args) => {
    const a = args as Record<string, unknown>
    const spaceId = a['spaceId'] as string
    // Local date, like the seed's daily page and the backend's `chrono::Local`.
    const todayIso = todayDate()
    const pageId =
      findLivePageByTitle(todayIso, spaceId) ?? createPageInSpace(null, todayIso, spaceId)
    const { planned, warnings } = plannedFromText({
      kind: 'text',
      text: bulletOpeningTasks(a['content'] as string),
    })
    if (planned.length === 0) throw validationRejection('there is nothing to append')
    // The day it may have made is not among them: undoing a capture leaves it.
    const opRefs: OpRefs = []
    const names = resolveInboundNames(
      planned.map((block) => block.content),
      spaceId,
      opRefs,
    )
    const under = { parent_id: pageId, page_id: pageId }
    // Above a last line that nothing is on, as `blank_last_line`.
    const lines = liveChildren(pageId)
    const last = lines.at(-1)
    const isBlank =
      last !== undefined &&
      ((last['content'] as string | null) ?? '').trim() === '' &&
      last['todo_state'] == null &&
      liveChildren(last['id'] as string).length === 0 &&
      ![...attachments.values()].some((file) => file['block_id'] === last['id'])
    const slot = lines.length - (isBlank ? 1 : 0)
    const rows = writePasted(under, planned, names.contents, false, slot, opRefs)
    return {
      page: { ...(blocks.get(pageId) as Record<string, unknown>) },
      blocks: [...names.created, ...rows],
      warnings,
      op_refs: opRefs,
    }
  }),
} satisfies Pick<
  TypedHandlers,
  | 'list_blocks'
  | 'list_trash'
  | 'search_trash'
  | 'create_block'
  | 'create_blocks_batch'
  | 'duplicate_block'
  | 'paste_blocks'
  | 'edit_block'
  | 'delete_block'
  | 'delete_blocks_by_ids'
  | 'restore_block'
  | 'purge_block'
  | 'restore_blocks_by_ids'
  | 'purge_blocks_by_ids'
  | 'get_block'
  | 'batch_resolve'
  | 'move_block'
  | 'move_blocks_batch'
  | 'move_blocks_to_space'
  | 'preview_space_move'
  | 'list_property_loss_values'
  | 'count_trash'
  | 'trash_descendant_counts'
  | 'first_child_for_blocks'
  | 'quick_capture_block'
>
