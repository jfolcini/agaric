import type { TFunction } from 'i18next'

import type { HistoryEntry, PageResponse } from '@/lib/bindings'
import { UNDO_GROUP_WINDOW_MS } from '@/lib/constants'
import { displayPageTitle, formatCompactDate } from '@/lib/date-utils'
import { logger } from '@/lib/logger'

/** The `page_id` that asks `list_page_history` and `restore_page_to_op` for every page. */
export const ALL_PAGES_HISTORY_ID = '__all__'

/** The label key of each op type the backend writes (`OpType::as_str`), in filter-menu order. */
export const OP_TYPE_LABEL_KEYS: Readonly<Record<string, string>> = {
  edit_block: 'history.opTypeEdit',
  create_block: 'history.opTypeCreate',
  delete_block: 'history.opTypeDelete',
  move_block: 'history.opTypeMove',
  add_tag: 'history.opTypeAddTag',
  remove_tag: 'history.opTypeRemoveTag',
  add_page_alias: 'history.opTypeAddPageAlias',
  remove_page_alias: 'history.opTypeRemovePageAlias',
  set_property: 'history.opTypeSetProperty',
  delete_property: 'history.opTypeDeleteProperty',
  set_property_def: 'history.opTypeSetPropertyDef',
  rename_property_key: 'history.opTypeRenamePropertyKey',
  rename_property_option: 'history.opTypeRenamePropertyOption',
  rewrite_properties: 'history.opTypeRewriteProperties',
  add_attachment: 'history.opTypeAddAttachment',
  delete_attachment: 'history.opTypeRemoveAttachment',
  rename_attachment: 'history.opTypeRenameAttachment',
  restore_block: 'history.opTypeRestore',
  purge_block: 'history.opTypePurge',
}

/** An op type in words; one with no label shows as itself, and is logged. */
export function opTypeLabel(opType: string, t: TFunction): string {
  const key = OP_TYPE_LABEL_KEYS[opType]
  if (key !== undefined) return t(key)
  logger.warn('history-utils', 'no label for op type', { opType })
  return opType
}

/** An op-log payload as a plain object, or `null` for invalid JSON or any non-object value. */
export function parsePayloadObject(payload: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(payload)
    // `typeof null` is 'object' too, which passes `null` through as itself.
    return typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown> | null)
      : null
  } catch {
    return null
  }
}

/** The block an op changed; `null` for one that names none (a property definition, a file's delete). */
export function changedBlockId(entry: HistoryEntry): string | null {
  const id = parsePayloadObject(entry.payload)?.['block_id']
  return typeof id === 'string' ? id : null
}

/** How many pages a history reads down to where its first page ended: a sync can bring thousands. */
const MAX_READ_DOWN = 10

/**
 * The first page of a history, whose pages were read before with `before` as the first: read again
 * down to where that one ended, or what came in since would push as many entries off the last page.
 */
export async function readFirstPage(
  read: (cursor: string | null) => Promise<PageResponse<HistoryEntry>>,
  before: PageResponse<HistoryEntry> | undefined,
): Promise<PageResponse<HistoryEntry>> {
  const last = before?.items.at(-1)
  let page = await read(null)
  if (!before || !last) return page
  const items = [...page.items]
  const end = () => items.findIndex((e) => e.seq === last.seq && e.device_id === last.device_id)
  // Newest first, so one older than `last` says that `last` is gone.
  for (let pages = 1; pages < MAX_READ_DOWN && end() < 0 && page.has_more; pages++) {
    if ((items.at(-1)?.created_at ?? 0) < last.created_at) break
    page = await read(page.next_cursor)
    items.push(...page.items)
  }
  // Nothing was left to read below it then, so what is there now came in since.
  if (end() < 0 || !before.has_more) return { ...page, items }
  const { next_cursor, has_more } = before
  return { ...page, items: items.slice(0, end() + 1), next_cursor, has_more }
}

/** Edits of one block no further than this from the newest of them are one row of the History list. */
const EDIT_GROUP_MS = 5 * 60_000

/**
 * `entries`, newest first, with the edits that one spell of typing saved put together, and those of
 * one revert, written at once. A row that held a revert and what it reverted, itself a revert or
 * not, would revert to no change. One that `startsRow` joins none newer than itself.
 */
export function groupEdits(
  entries: readonly HistoryEntry[],
  startsRow: (entry: HistoryEntry) => boolean = () => false,
): HistoryEntry[][] {
  const groups: HistoryEntry[][] = []
  for (const entry of entries) {
    const group = groups.at(-1)
    const newest = group?.[0]
    const blockId = changedBlockId(entry)
    if (
      newest?.op_type === 'edit_block' &&
      entry.op_type === 'edit_block' &&
      newest.device_id === entry.device_id &&
      newest.agent === entry.agent &&
      newest.is_undo === entry.is_undo &&
      newest.created_at - entry.created_at <=
        (entry.is_undo ? UNDO_GROUP_WINDOW_MS : EDIT_GROUP_MS) &&
      blockId !== null &&
      blockId === changedBlockId(newest) &&
      !startsRow(entry)
    ) {
      ;(group as HistoryEntry[]).push(entry)
    } else groups.push([entry])
  }
  return groups
}

/** The label of a definition op, a rename, an option rename and a merge, by op type. */
const PROPERTY_KEY_OP_LABELS: Partial<
  Record<string, (payload: Record<string, unknown>) => string | null>
> = {
  set_property_def: (payload) => {
    const key = payload['key']
    return typeof key === 'string' && key.length > 0 ? key : null
  },
  rename_property_key: ({ old_key: oldKey, new_key: newKey }) =>
    typeof oldKey === 'string' && typeof newKey === 'string' ? `${oldKey} → ${newKey}` : null,
  rename_property_option: ({ key, old_option: from, new_option: to }) =>
    typeof key === 'string' && typeof from === 'string' && typeof to === 'string'
      ? `${key}: ${from} → ${to}`
      : null,
  // A merge writes `from`'s definition, then `into`'s; a type change
  // one; a removal or a conversion of the values that don't fit none,
  // only values of its key; a move of them none, a value removed under its key
  // then written under the other.
  rewrite_properties: (payload) => {
    const defs = payload['defs']
    if (!Array.isArray(defs)) return null
    if (payload['reason'] === 'change_type') return typeChangeLabel(defs[0])
    if (payload['reason'] === 'remove_unfit' || payload['reason'] === 'convert_unfit') {
      return valuesKey(payload['values'])
    }
    if (payload['reason'] === 'move_unfit') return moveLabel(payload['values'])
    const keys = defs.map((d: unknown) => (d as Record<string, unknown> | null)?.['key'])
    return keys.every((k) => typeof k === 'string') ? keys.join(' → ') : null
  },
}

/**
 * The key of a rewrite's `at`th value write. The first is a removal's or a
 * conversion's key, and a move's source.
 */
function valuesKey(values: unknown, at = 0): string | null {
  const key = Array.isArray(values)
    ? (values[at] as Record<string, unknown> | undefined)?.['key']
    : undefined
  return typeof key === 'string' ? key : null
}

/** `from → into` of a move's first two value writes. */
function moveLabel(values: unknown): string | null {
  const [from, into] = [valuesKey(values), valuesKey(values, 1)]
  return from !== null && into !== null ? `${from} → ${into}` : null
}

/** `key: from → to` of a type change's definition write. */
function typeChangeLabel(write: unknown): string | null {
  const w = write as {
    key?: unknown
    def?: { value_type?: unknown }
    prior?: { value_type?: unknown }
  }
  const [key, from, to] = [w?.key, w?.prior?.value_type, w?.def?.value_type]
  return typeof key === 'string' && typeof from === 'string' && typeof to === 'string'
    ? `${key}: ${from} → ${to}`
    : null
}

/**
 * Extract the raw `to_text` or `content` string from an op-log payload
 * WITHOUT truncation. Truncation is handled by CSS `line-clamp` in the UI.
 *
 * Also handles all three attachment payloads: none of
 * `AddAttachmentPayload`, `DeleteAttachmentPayload`, or
 * `RenameAttachmentPayload` (`src-tauri/agaric-store/src/op.rs`) carries
 * `to_text`/`content`, so without this an attachment row rendered with just
 * a badge, a time, and a `dev:xxxxxxxx` — nothing that answers "what
 * happened to this page". `add_attachment` and `delete_attachment` render
 * their `filename`; `rename_attachment` renders the `old_filename →
 * new_filename` transition. Every filename field is checked with
 * `.length > 0`, not just presence: `DeleteAttachmentPayload.filename` is
 * `#[serde(default)]` so older op-log rows deserialize it to `""`, and
 * a bare `??` on `RenameAttachmentPayload`'s two fields would let an empty
 * `old_filename` win over a populated `new_filename` (`""` is a string, not
 * `null`/`undefined` — `??` doesn't treat it as absent). Each half is
 * checked independently and a missing/empty one is simply omitted rather
 * than rendered as `undefined`/`""`.
 *
 * The two alias ops render their `alias`, the two tag ops their tag, a
 * definition op its `key`.
 *
 * Returns null when the payload is invalid JSON or has no text/filename
 * field to show.
 */
export function getPayloadRawContent(entry: HistoryEntry): string | null {
  const parsed = parsePayloadObject(entry.payload)
  if (parsed === null) return null
  if (typeof parsed['to_text'] === 'string') return parsed['to_text']
  if (typeof parsed['content'] === 'string') return parsed['content']
  if (entry.op_type === 'delete_attachment') {
    const filename = parsed['filename']
    return typeof filename === 'string' && filename.length > 0 ? filename : null
  }
  if (entry.op_type === 'rename_attachment') {
    const oldRaw = parsed['old_filename']
    const newRaw = parsed['new_filename']
    // `""` is a string, so `??` alone would let an empty `old_filename`
    // win over a populated `new_filename` — guard both
    // with `.length > 0`, same as the `delete_attachment` arm above.
    const oldFilename = typeof oldRaw === 'string' && oldRaw.length > 0 ? oldRaw : null
    const newFilename = typeof newRaw === 'string' && newRaw.length > 0 ? newRaw : null
    if (oldFilename && newFilename) return `${oldFilename} → ${newFilename}`
    return oldFilename ?? newFilename
  }
  if (entry.op_type === 'add_attachment') {
    const filename = parsed['filename']
    return typeof filename === 'string' && filename.length > 0 ? filename : null
  }
  if (entry.op_type === 'add_page_alias' || entry.op_type === 'remove_page_alias') {
    const alias = parsed['alias']
    return typeof alias === 'string' && alias.length > 0 ? alias : null
  }
  const propertyKeyLabel = PROPERTY_KEY_OP_LABELS[entry.op_type]
  if (propertyKeyLabel) return propertyKeyLabel(parsed)
  // The tag that an `add_tag` or `remove_tag` was about, as a block's text names one.
  return typeof parsed['tag_id'] === 'string' ? `#[${parsed['tag_id']}]` : null
}

/**
 * Extract property key/value from set_property or delete_property payloads.
 * The value is whichever typed slot (`value_text`, `value_num`, …) the op
 * filled, a list op's items joined; a ref is returned as the id it
 * names (`ref`), for the caller to name.
 * Returns null when the payload is invalid or not a property operation.
 */
export function getPropertyPayload(
  entry: HistoryEntry,
): { key: string; value?: string; ref?: string } | null {
  if (entry.op_type !== 'set_property' && entry.op_type !== 'delete_property') {
    return null
  }
  const parsed = parsePayloadObject(entry.payload)
  if (parsed === null || typeof parsed['key'] !== 'string') return null
  const key = parsed['key']
  const list = parsed['value_list']
  if (Array.isArray(list)) return { key, value: list.map(String).join(', ') }
  const ref = parsed['value_ref']
  if (typeof ref === 'string') return { key, ref }
  const date = parsed['value_date']
  const value = [
    parsed['value_text'],
    typeof date === 'string' ? formatCompactDate(date) : date,
    parsed['value_num'],
    parsed['value_bool'],
  ].find(
    (slot) => typeof slot === 'string' || typeof slot === 'number' || typeof slot === 'boolean',
  )
  return value === undefined ? { key } : { key, value: String(value) }
}

/**
 * The text a block's history can give back from `entry`: what an edit wrote, or
 * what the block was created with. `null` for any other change, and for a block
 * created empty.
 */
export function getRestorableText(entry: HistoryEntry): string | null {
  const parsed = parsePayloadObject(entry.payload)
  return (parsed?.['to_text'] ?? (parsed?.['content'] || null)) as string | null
}

/** `getPayloadRawContent`, with a created page's title as `displayPageTitle` shows it. */
export function getPayloadDisplayContent(entry: HistoryEntry): string | null {
  const content = getPayloadRawContent(entry)
  // Only `create_block` carries a `block_type`.
  const createsPage = parsePayloadObject(entry.payload)?.['block_type'] === 'page'
  if (!createsPage) return content
  return content && displayPageTitle(content)
}
