/**
 * Tauri mock handlers -- Block properties, property defs, and task columns (todo/priority/dates).
 *
 * Split out of the former monolithic `handlers.ts`. Every handler
 * body below is UNCHANGED from the original -- only relocated. Shared
 * mutable mock state (`blocks`, `opLog`, `properties`, ...) and cross-domain
 * helpers come from `./shared` / `@/lib/tauri-mock/seed`, the single source
 * every domain module reads and writes -- there is no per-domain copy of any
 * store.
 */

import type {
  OpRef,
  PropertyMergeCounts,
  PropertyTypeChangeCounts,
  PropertyUnfitCounts,
  TaggedWriteCounts,
  UnfitMoveCounts,
  UnfitValueReplacement,
  SortKey,
} from '@/lib/bindings'
import { EVENT_PROPERTY_CHANGED } from '@/lib/block-event-names'
import {
  CANVAS_EDGE_KEY_PREFIX,
  INTERNAL_PROPERTY_KEYS,
  isInternalPropertyKey,
} from '@/lib/block-utils'
import {
  BUILTIN_PROPERTY_DEFS,
  REPEAT_RULE_BOUNDS,
  SYSTEM_MANAGED_PROPERTY_KEYS,
} from '@/lib/property-save-utils'
import { isIsoDate } from '@/lib/search-query/is-iso-date'
import { compareUtf8Bytes, foldAsciiUppercase } from '@/lib/sqlite-collation'
import { isClosedTaskState } from '@/lib/task-states'
import { emitEvent } from '@/lib/tauri-mock/events'
import {
  blocksHandlers,
  duplicateRow,
  duplicateSubtree,
  liveChildren,
  paginateKeyset,
} from '@/lib/tauri-mock/handlers/blocks'
import { isTemplateBlock } from '@/lib/tauri-mock/handlers/search'
import {
  type TypedHandlers,
  appErrorRejection,
  assertValidDateFormat,
  assertValidDateValue,
  assertValidListValue,
  assertValidReservedPropertyValue,
  assertSelectOption,
  assertValidSetPropertyValue,
  definitionSpaceOf,
  isKeyList,
  isLiveSpace,
  isQueryBlock,
  notFoundRejection,
  onLocalDay,
  ownerSpaceOf,
  pageRequestLimit,
  propertyDefinition,
  rejectNonSpaceHolder,
  returnEmptyPage,
  storedPropertyFields,
  validationRejection,
  readActiveSpaceScope,
  sameText,
  refInclusiveTags,
  tagAndNestedIds,
} from '@/lib/tauri-mock/handlers/shared'
import { resolveRefValue } from '@/lib/tauri-mock/names'
import {
  listField,
  mergePropertyKey,
  parsePropertyDefOptions,
  previewPropertyMerge,
  refuseBuiltinKey,
  refuseInternalKey,
  refuseNewDefinitionKey,
  refuseNewPropertyName,
  renamePropertyKey,
  renamePropertyOption,
  retypeKey,
  validatePropertyDefShape,
} from '@/lib/tauri-mock/property-keys'
import {
  changePropertyType,
  previewPropertyTypeChange,
  type TypeTarget,
  propertyTypeChangeValues,
} from '@/lib/tauri-mock/property-type-change'
import {
  addUnfitValuesToOptions,
  convertUnfitPropertyValues,
  distinctUnfitValues,
  moveUnfitPropertyValues,
  previewUnfitPropertyMove,
  removeUnfitPropertyValues,
  unfitCounts,
  unfitValues,
} from '@/lib/tauri-mock/property-unfit'
import { shiftDate } from '@/lib/tauri-mock/recurrence'
import { setPageGroupSpace, valueFieldsOf } from '@/lib/tauri-mock/revert'
import {
  allOrNothing,
  appSettings,
  blockTags,
  blocks,
  type MockOpLogEntry,
  opLog,
  properties,
  propertyDefs,
  pushOp,
  pushPropertyDefOp,
  spacePropertyDefs,
  todayDate,
} from '@/lib/tauri-mock/seed'
import { MAX_REVERT_OPS } from '@/lib/tauri-mock/space-move'

/** A block id as it is stored: `BlockId::from_string(s)` answering `s` itself. */
const CANONICAL_ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/

/** #4554 — the two `app_settings` keys `reminders::get_settings` reads; `'1'` = enabled. */
const REMINDERS_ENABLED_KEY = 'reminders.enabled'
const REMINDERS_TIME_KEY = 'reminders.time'
/** The two `app_settings` keys `reminders::set_text` writes. */
const REMINDERS_CHANNEL_NAME_KEY = 'reminders.channel_name'
const REMINDERS_DUE_TODAY_KEY = 'reminders.due_today'
/** The `app_settings` key `tray::keep_running` reads; `'1'` = on. */
const KEEP_RUNNING_KEY = 'tray.keep_running'

/**
 * Reserved column-backed property keys and the block-row value channel
 * each one projects into. Mirrors the backend `reserved_key_blocks_column` /
 * `project_set_property_to_sql`: these keys are the single source of truth on
 * the block ROW, never a `block_properties` row.
 */
const RESERVED_PROPERTY_COLUMN: Record<string, 'value_text' | 'value_date'> = {
  todo_state: 'value_text',
  priority: 'value_text',
  due_date: 'value_date',
  scheduled_date: 'value_date',
}

/** A `block_properties` row's typed value columns: the `from_value` its undo restores. */
function typedValueOf(row: Record<string, unknown>): Record<string, unknown> {
  return {
    value_text: (row['value_text'] as string | null) ?? null,
    value_num: (row['value_num'] as number | null) ?? null,
    value_date: (row['value_date'] as string | null) ?? null,
    value_ref: (row['value_ref'] as string | null) ?? null,
    value_bool: (row['value_bool'] as number | null) ?? null,
    ...listField(row),
  }
}

/**
 * Delete `key`'s `block_properties` row, appending the op with the prior value
 * its undo re-adds.
 */
function deletePropertyRow(blockId: string, key: string): { device_id: string; seq: number } {
  const priorRow = properties.get(blockId)?.get(key)
  const fromValue = priorRow ? typedValueOf(priorRow) : null
  properties.get(blockId)?.delete(key)
  const op = pushOp('delete_property', { block_id: blockId, key, from_value: fromValue })
  return { device_id: op.device_id, seq: op.seq }
}

/**
 * `set_property_in_tx` for a `block_properties` key: the row, and the op with
 * the value its undo restores (`from_value: null` when the block held none).
 */
export function writePropertyRow(
  blockId: string,
  key: string,
  value: Record<string, unknown>,
): MockOpLogEntry {
  const prior = properties.get(blockId)?.get(key)
  if (!properties.has(blockId)) properties.set(blockId, new Map())
  properties.get(blockId)?.set(key, {
    key,
    value_text: null,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
    ...storedPropertyFields(blockId, key, value),
  })
  return pushOp('set_property', {
    block_id: blockId,
    key,
    from_value: prior ? typedValueOf(prior) : null,
  })
}

/** Whether `tag`, or a tag it nests under, lists `key`. */
function offersKey(tag: Record<string, unknown>, key: string): boolean {
  const name = foldAsciiUppercase(tag['content'] as string)
  return [...blocks.values()].some((other) => {
    const listed = properties.get(other['id'] as string)?.get('tag_properties')?.['value_list']
    return (
      Array.isArray(listed) &&
      listed.includes(key) &&
      ownerSpaceOf(other) === ownerSpaceOf(tag) &&
      (other === tag ||
        (other['block_type'] === 'tag' &&
          other['deleted_at'] == null &&
          name.startsWith(`${foldAsciiUppercase(other['content'] as string)}/`)))
    )
  })
}

/** `value` as `serde_json` writes it, the keys of every object in order. */
const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_, part: unknown) =>
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).toSorted(([a], [b]) => compareUtf8Bytes(a, b)))
      : part,
  )

/** `moved_table` (`commands/property_keys.rs`); `null` when `text` does not name `oldKey`. */
function movedTable(
  text: unknown,
  oldKey: string,
  newKey: string,
  offersNew: boolean,
): string | null {
  if (typeof text !== 'string') return null
  const table = JSON.parse(text) as Record<string, unknown>
  let named = false
  const follow = <T>(part: string, keyOf: (item: T) => unknown, withKey: (item: T) => T): void => {
    const items = table[part]
    if (!Array.isArray(items)) return
    named ||= items.some((item) => keyOf(item) === oldKey)
    const kept =
      part === 'filters' || (part === 'sort' && !items.some((item) => keyOf(item) === newKey))
    const dropped = offersNew ? oldKey : newKey
    const moved = items
      .filter((item) => kept || keyOf(item) !== dropped)
      .map((item) => (keyOf(item) === oldKey ? withKey(item) : item))
    table[part] = [...new Map(moved.map((item) => [sortedJson(item), item])).values()]
  }
  follow<SortKey>(
    'sort',
    ({ source }) => (source.type === 'Property' ? source.key : null),
    (item) => ({ ...item, source: { type: 'Property', key: newKey } }),
  )
  for (const part of ['order', 'hidden']) {
    follow<string>(
      part,
      (key) => key,
      () => newKey,
    )
  }
  follow<{ column: string }>(
    'filters',
    ({ column }) => column,
    (item) => ({ ...item, column: newKey }),
  )
  return named ? sortedJson(table) : null
}

/**
 * `move_tag_key` (`commands/property_keys.rs`): every tag of `spaceId` that
 * lists `oldKey`, the Trash's included, lists and gives a default for `newKey`
 * in its place, keeping what it has under a `newKey` it lists, and shows its
 * table by it. Appends the ops to `response`'s.
 */
function withTagKeyMoved(
  response: Record<string, unknown>,
  spaceId: string,
  oldKey: string,
  newKey: string,
): Record<string, unknown> {
  const refs: OpRef[] = []
  const write = (tagId: string, key: string, value: Record<string, unknown>): void => {
    const op = writePropertyRow(tagId, key, value)
    refs.push({ device_id: op.device_id, seq: op.seq })
  }
  // Read before a list changes, as the backend does.
  const offersNew = new Set([...blocks.values()].filter((tag) => offersKey(tag, newKey)))
  for (const id of [...properties.keys()].toSorted(compareUtf8Bytes)) {
    const tag = blocks.get(id)
    if (tag?.['block_type'] !== 'tag' || ownerSpaceOf(tag) !== spaceId) continue
    const text = properties.get(id)?.get('tag_defaults')?.['value_text']
    const keys = properties.get(id)?.get('tag_properties')?.['value_list']
    const lists = (key: string): boolean => Array.isArray(keys) && keys.includes(key)
    const given = new Map<string, unknown>(
      typeof text === 'string' ? Object.entries(JSON.parse(text)) : [],
    )
    const leftOver = !lists(newKey) && given.delete(newKey)
    if (lists(oldKey) && (given.has(oldKey) || leftOver)) {
      if (given.has(oldKey) && !given.has(newKey)) given.set(newKey, given.get(oldKey))
      given.delete(oldKey)
      const sorted = [...given].toSorted(([a], [b]) => compareUtf8Bytes(a, b))
      write(id, 'tag_defaults', { value_text: JSON.stringify(Object.fromEntries(sorted)) })
    }
    for (const list of ['tag_properties', 'tag_referenced_by']) {
      const listed = properties.get(id)?.get(list)?.['value_list']
      if (!Array.isArray(listed) || !listed.includes(oldKey)) continue
      const value_list = listed.includes(newKey)
        ? listed.filter((key) => key !== oldKey)
        : listed.map((key) => (key === oldKey ? newKey : key))
      write(id, list, { value_list })
    }
    const table = properties.get(id)?.get('tag_table')?.['value_text']
    const moved = movedTable(table, oldKey, newKey, offersNew.has(tag))
    if (moved !== null) write(id, 'tag_table', { value_text: moved })
  }
  return { ...response, op_refs: [...(response['op_refs'] as OpRef[]), ...refs] }
}

/** Stamp `key` with today's date. */
function stampToday(blockId: string, key: string): void {
  writePropertyRow(blockId, key, { value_date: todayDate() })
}

/**
 * `write_todo_timestamp_transitions_in_tx` (`commands/properties.rs`), which
 * every `todo_state` writer runs: `created_at` first, then `completed_at`.
 */
function writeTaskStampTransitions(
  blockId: string,
  fromState: string | null,
  toState: string | null,
): void {
  writeCreatedAtTransition(blockId, fromState, toState)
  writeCompletedAtTransition(blockId, fromState, toState)
}

/**
 * The `created_at` half: stamped today when a block becomes an open task (from
 * no state or DONE), cleared when it stops being a task, and only when the
 * block holds one.
 */
function writeCreatedAtTransition(
  blockId: string,
  fromState: string | null,
  toState: string | null,
): void {
  if ((fromState === null || fromState === 'DONE') && (toState === 'TODO' || toState === 'DOING')) {
    stampToday(blockId, 'created_at')
  } else if (fromState !== null && toState === null && properties.get(blockId)?.has('created_at')) {
    deletePropertyRow(blockId, 'created_at')
  }
}

/**
 * The `completed_at` half: present iff `todo_state = 'DONE'`. Stamped
 * today on an edge into DONE; cleared on an edge out of it, or when a block
 * stops being a task, and only when the block holds one.
 */
function writeCompletedAtTransition(
  blockId: string,
  fromState: string | null,
  toState: string | null,
): void {
  const wasDone = fromState === 'DONE'
  const isDone = toState === 'DONE'
  const prior = properties.get(blockId)?.get('completed_at')
  if (isDone && !wasDone) {
    stampToday(blockId, 'completed_at')
  } else if (!isDone && prior && (wasDone || (fromState !== null && toState === null))) {
    deletePropertyRow(blockId, 'completed_at')
  }
}

/**
 * Route a reserved-key `set_property` onto the block's dedicated column (NOT
 * `block_properties`) and append the op, with the `prior` an undo gives the
 * column back.
 * Returns the `WithOps<BlockRow>` response (or null when the block is absent).
 */
function setReservedColumnProperty(
  blockId: string,
  key: string,
  channel: 'value_text' | 'value_date',
  valueText: string | null,
  valueDate: string | null,
): Record<string, unknown> | null {
  const channelValue = channel === 'value_text' ? valueText : valueDate
  // Reserved keys carry their own value contract the backend VALIDATES
  // (never normalizes): todo_state membership (case-sensitive) and non-empty
  // dates. Enforce it here so an invalid reserved value (e.g. a lowercase
  // `done`) fails instead of landing raw on the column.
  assertValidReservedPropertyValue(key, channel, channelValue)
  const b = blocks.get(blockId)
  const prior = (b?.[key] as string | null | undefined) ?? null
  if (b) b[key] = channelValue
  const op = pushOp('set_property', {
    block_id: blockId,
    key,
    prior: valueFieldsOf({ [channel]: prior }),
  })
  return b ? { ...b, op_refs: [{ device_id: op.device_id, seq: op.seq }] } : null
}

/**
 * `space` is the `blocks.space_id` column, never a `block_properties`
 * row (migration 0088). `validate_space_target_in_tx`: only a page or a
 * top-level tag holds it, and it names a live space. Returns the
 * `WithOps<BlockRow>` response.
 */
function setSpaceProperty(
  target: Record<string, unknown>,
  valueRef: string | null,
): Record<string, unknown> {
  const blockId = target['id'] as string
  rejectNonSpaceHolder(target)
  if (valueRef === null || !isLiveSpace(valueRef)) {
    throw validationRejection(
      `space_id '${valueRef}' does not refer to a live, registered space block`,
    )
  }
  const fromSpace = (target['space_id'] as string | null | undefined) ?? null
  setPageGroupSpace(blocks, blockId, valueRef)
  const op = pushOp('set_property', {
    block_id: blockId,
    key: 'space',
    from_value: fromSpace === null ? null : typedValueOf({ value_ref: fromSpace }),
  })
  return { ...target, op_refs: [{ device_id: op.device_id, seq: op.seq }] }
}

/**
 * `set_todo_state_in_tx` (`commands/properties.rs`), which every single-block
 * `todo_state` writer runs: `write` sets the state and appends its op, the
 * The stamps follow, and the edge into DONE makes the task's next occurrence
 * (`handle_recurrence_in_tx`). The backend writes it all in one transaction,
 * so the occurrence is read before the first write: a rule that cannot advance
 * refuses the whole write. The batch writers skip the occurrence, as the
 * backend's do. The edge into CANCELLED ends the series, unless `skipOccurrence`
 * makes the next occurrence, which a DONE task may have already.
 * `repeatNeedsDate`: a repeat with no date to shift made none.
 */
function writeTodoState<R>(
  blockId: string,
  toState: string | null,
  write: (fromState: string | null) => R,
  skipOccurrence = false,
): { result: R; repeatNeedsDate: boolean; nextDate?: string | undefined } {
  const fromState = (blocks.get(blockId)?.['todo_state'] as string | null | undefined) ?? null
  const skips = toState === 'CANCELLED' && skipOccurrence
  const advances =
    toState === 'DONE' || (skips && (fromState !== 'DONE' || !occurrenceMadeFrom(blockId)))
  const next = advances && fromState !== toState ? nextOccurrence(blockId) : null
  const result = write(fromState)
  writeTaskStampTransitions(blockId, fromState, toState)
  if (next === NEEDS_DATE) return { result, repeatNeedsDate: true }
  if (next !== null) createOccurrence(next)
  if (toState === 'CANCELLED' && fromState !== toState && !skipOccurrence) endSeries([blockId])
  const nextDate = [next?.due, next?.scheduled].filter((day) => day != null).toSorted()[0]
  return { result, repeatNeedsDate: false, nextDate }
}

/** What `build_recurrence_sibling_in_tx` reads before it writes the next occurrence. */
interface Occurrence {
  original: Record<string, unknown>
  rule: string
  due: string | null
  scheduled: string | null
  until: string | null
  count: number | null
  seq: number | null
  originId: string
}

/**
 * A date column shifted by `rule`, refused as `shift_date`'s `Err` refuses.
 * `firstDate` is that column of the first task of the series.
 */
function shiftedColumn(date: unknown, rule: string, firstDate: unknown): string | null {
  if (typeof date !== 'string') return null
  const first = typeof firstDate === 'string' ? firstDate : null
  const shifted = shiftDate(date, rule, new Date(), first)
  if ('err' in shifted) throw validationRejection(shifted.err)
  return shifted.ok
}

/** `RecurrenceOutcome::NeedsDate`: the task repeats but has no date to shift. */
const NEEDS_DATE = 'needs-date'

/**
 * The reads of `build_recurrence_sibling_in_tx` (`agaric-engine/src/recurrence/compute.rs`)
 * and `remaining_repeat_bounds`: null when the block has no `repeat` rule or
 * an end condition fires, {@link NEEDS_DATE} when it has neither date. `repeat-until`
 * is checked against the shifted due date, else the scheduled one, and only when
 * there is one; one that is not a `YYYY-MM-DD` date ends the chain. Null too when
 * the series already has an open task on that date.
 */
function nextOccurrence(blockId: string): Occurrence | typeof NEEDS_DATE | null {
  const props = properties.get(blockId)
  const read = (key: string, column: string): unknown => props?.get(key)?.[column] ?? null
  const rule = read('repeat', 'value_text') as string | null
  const original = blocks.get(blockId)
  if (rule === null || !original) return null
  const originId = seriesOrigin(blockId)
  const first = blocks.get(originId)
  const due = shiftedColumn(original['due_date'], rule, first?.['due_date'])
  const scheduled = shiftedColumn(original['scheduled_date'], rule, first?.['scheduled_date'])
  const reference = due ?? scheduled
  const until = read('repeat-until', 'value_date') as string | null
  if (until !== null && reference !== null && (!isIsoDate(until) || reference > until)) return null
  // `as i64` truncates the counter's `f64`.
  const count = read('repeat-count', 'value_num') as number | null
  const seq = read('repeat-seq', 'value_num') as number | null
  if (count !== null && Math.trunc(seq ?? 0) >= Math.trunc(count)) return null
  if (original['due_date'] == null && original['scheduled_date'] == null) return NEEDS_DATE
  if (seriesHasOpenTaskOn(blockId, reference)) return null
  return { original, rule, due, scheduled, until, count, seq, originId }
}

/** `series_origin`: the first task of the series `blockId` belongs to. */
function seriesOrigin(blockId: string): string {
  return (
    (properties.get(blockId)?.get('repeat-origin')?.['value_text'] as string | null | undefined) ??
    blockId
  )
}

/** The date an occurrence is told apart by: its due date, else its scheduled one. */
function dateOf(block: Record<string, unknown>): string | null {
  return ((block['due_date'] ?? block['scheduled_date']) as string | null | undefined) ?? null
}

const isOpenTask = (block: Record<string, unknown>): boolean =>
  block['todo_state'] === 'TODO' || block['todo_state'] === 'DOING'

/** `series_has_open_task_on`: whether the series of `blockId` has an open task on `date`. */
function seriesHasOpenTaskOn(blockId: string, date: string | null): boolean {
  const originId = seriesOrigin(blockId)
  return [...blocks.values()].some(
    (b) =>
      b['deleted_at'] == null &&
      isOpenTask(b) &&
      dateOf(b) === date &&
      seriesOrigin(b['id'] as string) === originId,
  )
}

/** `next_occurrences`, for one task: the occurrence made from it, if it repeats and has one. */
function occurrenceMadeFrom(id: string): Record<string, unknown> | undefined {
  if (!properties.get(id)?.has('repeat')) return undefined
  const originId = seriesOrigin(id)
  // `blocks` holds them in the order they were made, which is the id order.
  return [...blocks.values()].find(
    (b) =>
      (b['id'] as string) > id &&
      properties.get(b['id'] as string)?.get('repeat-origin')?.['value_text'] === originId &&
      (b['deleted_at'] == null || isClosedTaskState(b['todo_state'] as string | null)),
  )
}

/**
 * `end_series_in_tx`: the open occurrence made from each repeating task of
 * `cancelled` goes to the Trash.
 */
function endSeries(cancelled: string[]): void {
  // All are read before the first goes.
  for (const next of cancelled.map(occurrenceMadeFrom)) {
    if (next !== undefined && next['deleted_at'] == null && isOpenTask(next)) {
      blocksHandlers.delete_block({ blockId: next['id'] })
    }
  }
}

/**
 * `copy_tags` and `copy_properties`: the live tags, the priority and the
 * properties of `original`, but the keys the app keeps for itself.
 */
function copyTagsAndProperties(original: Record<string, unknown>, id: string): void {
  const from = original['id'] as string
  copyTags(from, id)
  const priority = (original['priority'] as string | null | undefined) ?? null
  if (priority !== null) setReservedColumnProperty(id, 'priority', 'value_text', priority, null)
  const rows = [...(properties.get(from)?.values() ?? [])]
    .filter(({ key }) => !isInternalPropertyKey(key as string) && !REPEAT_BOUNDS.has(key as string))
    .toSorted((x, y) => compareUtf8Bytes(x['key'] as string, y['key'] as string))
  for (const row of rows) writePropertyRow(id, row['key'] as string, typedValueOf(row))
}

/** `copy_tags`: the live tags `from` holds, onto `id`. */
function copyTags(from: string, id: string): void {
  const tags = [...(blockTags.get(from) ?? [])]
    .filter((tagId) => blocks.has(tagId) && blocks.get(tagId)?.['deleted_at'] == null)
    .toSorted(compareUtf8Bytes)
  blockTags.set(id, new Set(tags))
  for (const tagId of tags) pushOp('add_tag', { block_id: id, tag_id: tagId })
}

const DAY_MS = 86_400_000

/** `date` as days since 1970. */
const dayOf = (date: string): number => Date.parse(date) / DAY_MS

/**
 * `copy_lines_to_next_occurrence_in_tx`: the lines under `original` under
 * `nextId`, its next occurrence, their tasks open again, their dates moved as far
 * as the task's own, then the tags attached to them. Of the occurrences a
 * repeating line made only the newest is copied, on the first one's dates. The
 * refusals (too many ops for one undo, a value that cannot be copied) are not
 * modelled.
 */
function copyLines(original: Record<string, unknown>, nextId: string): void {
  const from = original['id'] as string
  const date = dateOf(original)
  const next = blocks.get(nextId) as Record<string, unknown>
  const nextDate = dateOf(next)
  const days = date !== null && nextDate !== null ? dayOf(nextDate) - dayOf(date) : 0
  const lines = duplicateSubtree(from).slice(1)
  const occurrencesOf = (row: Record<string, unknown>): Record<string, unknown>[] => {
    const id = row['id'] as string
    if (!properties.get(id)?.has('repeat')) return [row]
    const series = lines.filter(
      (line) =>
        properties.get(line['id'] as string)?.has('repeat') &&
        seriesOrigin(line['id'] as string) === seriesOrigin(id),
    )
    return series.toSorted((x, y) => compareUtf8Bytes(x['id'] as string, y['id'] as string))
  }
  const copyIdOf = new Map([[from, nextId]])
  const copied: [from: string, to: string][] = []
  for (const row of lines) {
    const parentId = copyIdOf.get(row['parent_id'] as string)
    const occurrences = occurrencesOf(row)
    const newest = occurrences.at(-1) as Record<string, unknown>
    // An older occurrence is left out with what is under it, unless that holds the newest.
    if (parentId === undefined || !duplicateSubtree(row['id'] as string).includes(newest)) continue
    const first = (row === newest ? occurrences[0] : row) as Record<string, unknown>
    const moved = (column: string): string | null => {
      if (typeof row[column] !== 'string') return null
      const held = (first[column] ?? row[column]) as string
      return new Date((dayOf(held) + days) * DAY_MS).toISOString().slice(0, 10)
    }
    const copy = duplicateRow(
      {
        ...row,
        page_id: next['page_id'],
        todo_state: row['todo_state'] == null ? null : 'TODO',
        due_date: moved('due_date'),
        scheduled_date: moved('scheduled_date'),
      },
      parentId,
      Number.MAX_SAFE_INTEGER,
      [],
    )
    copyIdOf.set(row['id'] as string, copy['id'] as string)
    copied.push([row['id'] as string, copy['id'] as string])
  }
  for (const [line, copy] of copied) copyTags(line, copy)
}

/** The bounds `copy_repeat_bounds` carries itself. */
const REPEAT_BOUNDS: ReadonlySet<string> = new Set(['repeat-until', 'repeat-count'])

/**
 * `create_recurrence_sibling`: the next occurrence right after the original,
 * then its properties in the backend's order (`seed_sibling_todo_and_repeat`,
 * `copy_shifted_dates`, `copy_repeat_bounds`, then what it carries over), then
 * the lines under it.
 * The state is the column alone: a `set_property_in_tx` write stamps nothing.
 * `repeat-seq` advances only beside a `repeat-count` (`copy_repeat_counter`).
 */
function createOccurrence(next: Occurrence): void {
  const { original } = next
  const parentId = (original['parent_id'] ?? null) as string | null
  const { id } = blocksHandlers.create_block({
    blockType: original['block_type'],
    content: original['content'] ?? '',
    parentId,
    index: liveChildren(parentId).indexOf(original) + 1,
    scope: {
      kind: 'active',
      space_id: (original['space_id'] as string | null) ?? ownerSpaceOf(original),
    },
  })
  setReservedColumnProperty(id, 'todo_state', 'value_text', 'TODO', null)
  writePropertyRow(id, 'repeat', { value_text: next.rule })
  if (next.due !== null) setReservedColumnProperty(id, 'due_date', 'value_date', null, next.due)
  if (next.scheduled !== null) {
    setReservedColumnProperty(id, 'scheduled_date', 'value_date', null, next.scheduled)
  }
  if (next.until !== null) writePropertyRow(id, 'repeat-until', { value_date: next.until })
  if (next.count !== null) {
    writePropertyRow(id, 'repeat-count', { value_num: next.count })
    writePropertyRow(id, 'repeat-seq', { value_num: Math.trunc(next.seq ?? 0) + 1 })
  }
  writePropertyRow(id, 'repeat-origin', { value_ref: next.originId })
  copyTagsAndProperties(original, id)
  copyLines(original, id)
}

/**
 * `response`, after one `block:properties-changed` per block in `blockIds`
 * naming `changedKeys`: what the backend's wrapper emits once its `_inner`
 * commits (`property_changed_events`). The write is the `response` argument,
 * so a refused one throws before anything is emitted.
 */
function propertiesChanged<T>(
  blockIds: readonly string[],
  changedKeys: readonly string[],
  response: T,
): T {
  for (const blockId of blockIds) {
    emitEvent(EVENT_PROPERTY_CHANGED, { block_id: blockId, changed_keys: [...changedKeys] })
  }
  return response
}

/** The `PropertyTypeTarget` a type-change command's arguments name. */
function typeTarget(a: Record<string, unknown>): TypeTarget {
  return {
    valueType: a['valueType'] as string,
    options: (a['options'] as string | null) ?? null,
    multiple: (a['multiple'] as boolean | null) ?? null,
    separator: (a['separator'] as TypeTarget['separator']) ?? null,
  }
}

/** `normalized_description`: trimmed, `null` when nothing is left. */
function normalizedDescription(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed === '' ? null : trimmed
}

/** `fetch_live_block_in_tx`: the block a write may touch, or the backend's refusal. */
function liveBlock(blockId: string): Record<string, unknown> {
  const b = blocks.get(blockId)
  if (!b) throw notFoundRejection(`block '${blockId}' not found`)
  if (b['deleted_at'] != null) throw validationRejection(`block '${blockId}' has been soft-deleted`)
  return b
}

/** The item types whose list items the value typeahead offers. */
const LIST_VALUE_TYPES_OFFERED: ReadonlySet<string | undefined> = new Set([
  'text',
  'select',
  'url',
  undefined,
])

/** The type `key`'s definition gives in the space of the block `blockId`, trashed or not. */
function listItemType(blockId: string, key: string): string | undefined {
  const block = blocks.get(blockId)
  const spaceId =
    block === undefined ? null : ((block['space_id'] as string | null) ?? ownerSpaceOf(block))
  return spaceId === null
    ? undefined
    : (propertyDefs.get(spaceId)?.get(key)?.['value_type'] as string | undefined)
}

/** The typed value columns of a `set_property` call, one of them non-null. */
interface SetPropertyValues {
  valueText: string | null
  valueNum: number | null
  valueDate: string | null
  valueRef: string | null
  valueBool: boolean | null
  valueList: unknown[] | null
}

/**
 * Typed values are bundled under `value: SetPropertyArgs` (was 4 flat args).
 * Navigate the bundle to read each typed value column.
 */
function readSetPropertyValues(valueArgs: Record<string, unknown> | undefined): SetPropertyValues {
  return {
    valueText: (valueArgs?.['value_text'] as string | null) ?? null,
    valueNum: (valueArgs?.['value_num'] as number | null) ?? null,
    valueDate: (valueArgs?.['value_date'] as string | null) ?? null,
    valueRef: (valueArgs?.['value_ref'] as string | null) ?? null,
    valueBool: (valueArgs?.['value_bool'] as boolean | null) ?? null,
    valueList: (valueArgs?.['value_list'] as unknown[] | null) ?? null,
  }
}

/** The space a ref value is resolved in: the block's own, else its page's. */
function holderSpaceOf(blockId: string): string | null {
  const holder = blocks.get(blockId)
  return holder ? ((holder['space_id'] as string | null) ?? ownerSpaceOf(holder)) : null
}

/**
 * A list is taken by a definition that holds one, which takes nothing
 * else, and by an undeclared key. Returns the list with its ref items resolved.
 */
function checkedListValue(
  defSpace: string | null,
  blockId: string,
  key: string,
  valueList: unknown[] | null,
  valueCount: number,
): unknown[] | null {
  const listDef = propertyDefinition(defSpace, key)
  if (valueList === null) {
    if (valueCount === 1 && (listDef?.['multiple'] === true || isKeyList(key))) {
      throw validationRejection(`Property '${key}' holds a list; set it with value_list.`)
    }
    return null
  }
  let list = valueList
  // `read_typed_ref_list`: a ref item that is no block id is the page its
  // `[[Title]]` or title names in the block's space.
  if (listDef?.['multiple'] === true && listDef['value_type'] === 'ref') {
    const spaceId = holderSpaceOf(blockId)
    list = list.map((item) =>
      typeof item === 'string' && !CANONICAL_ULID.test(item)
        ? resolveRefValue(item, spaceId)
        : item,
    )
  }
  assertValidListValue(key, list, listDef)
  return list
}

/** Writes a `block_properties` row; the block row echoed with its `op_refs` (`WithOps<BlockRow>`). */
function writeTypedPropertyRow(
  blockId: string,
  key: string,
  v: SetPropertyValues,
): Record<string, unknown> | null {
  const op = writePropertyRow(blockId, key, {
    value_text: v.valueText,
    value_num: v.valueNum,
    value_date: v.valueDate,
    value_ref: v.valueRef,
    value_bool: v.valueBool === null ? null : v.valueBool ? 1 : 0,
    ...listField({ value_list: v.valueList }),
  })
  const b = blocks.get(blockId)
  return b ? { ...b, op_refs: [{ device_id: op.device_id, seq: op.seq }] } : null
}

/** A live page or content block of `spaceId` that a query lists: neither a template's nor a saved view. */
function isQueriedRow(b: Record<string, unknown>, spaceId: string | null): boolean {
  return (
    (b['block_type'] === 'page' || b['block_type'] === 'content') &&
    b['deleted_at'] == null &&
    ownerSpaceOf(b) === spaceId &&
    !isTemplateBlock(b) &&
    !properties.get(b['id'] as string)?.has('saved_view')
  )
}

/**
 * The tag page's set (`tagged_rows`, `commands/tag_properties.rs`):
 * live pages and content blocks of the tag's space carrying it (or, with
 * `includeNested`, a tag named under it) attached or inline, neither a
 * template's, a saved view nor a query block, which names the tag it looks for.
 */
function taggedBlockIds(tagId: string, includeNested: boolean): string[] {
  const tag = blocks.get(tagId)
  const tagIds = includeNested ? tagAndNestedIds(tagId) : new Set([tagId])
  return [...blocks.values()]
    .filter(
      (b) =>
        tag !== undefined &&
        isQueriedRow(b, ownerSpaceOf(tag)) &&
        !isQueryBlock(b['content']) &&
        [...refInclusiveTags(b['id'] as string)].some((t) => tagIds.has(t)),
    )
    .map((b) => b['id'] as string)
    .toSorted(compareUtf8Bytes)
}

/** Whether `blockId`'s row under `key` holds exactly the typed values `v`. */
function holdsValue(blockId: string, key: string, v: SetPropertyValues): boolean {
  const row = properties.get(blockId)?.get(key)
  if (!row) return false
  const bool = v.valueBool === null ? null : v.valueBool ? 1 : 0
  return (
    (row['value_text'] ?? null) === v.valueText &&
    (row['value_num'] ?? null) === v.valueNum &&
    (row['value_date'] ?? null) === v.valueDate &&
    (row['value_ref'] ?? null) === v.valueRef &&
    (row['value_bool'] ?? null) === bool &&
    JSON.stringify(row['value_list'] ?? null) === JSON.stringify(v.valueList)
  )
}

/** `plan` (`commands/tag_properties.rs`): the checked value and the blocks it writes. */
function planTaggedWrite(write: Record<string, unknown>) {
  const tagId = write['tag_id'] as string
  const key = write['key'] as string
  refuseBuiltinKey(key)
  refuseInternalKey(key)
  const tag = blocks.get(tagId)
  if (tag?.['block_type'] !== 'tag' || tag['deleted_at'] != null) {
    throw notFoundRejection(`tag '${tagId}' does not exist`)
  }
  const defSpace = ownerSpaceOf(tag)
  const v = readSetPropertyValues(write['value'] as Record<string, unknown> | undefined)
  assertValidSetPropertyValue(defSpace, key, v.valueText)
  const valueCount = Object.values(v).filter((x) => x !== null).length
  if (valueCount !== 1) {
    throw validationRejection(
      `SetProperty must have exactly 1 non-null value field, found ${valueCount}`,
    )
  }
  v.valueList = checkedListValue(defSpace, tagId, key, v.valueList, valueCount)
  if (v.valueDate !== null) assertValidDateFormat(v.valueDate)
  const counts = { added: 0, changed: 0 }
  const targets: string[] = []
  for (const id of taggedBlockIds(tagId, write['include_nested'] === true)) {
    if (!properties.get(id)?.has(key)) counts.added += 1
    else if (write['overwrite'] === true && !holdsValue(id, key, v)) counts.changed += 1
    else continue
    targets.push(id)
  }
  return { key, v, counts, targets }
}

/** The keys `list_suggested_properties_inner` offers `blockId`, each once. */
function suggestedProperties(blockId: string): Record<string, string>[] {
  const block = blocks.get(blockId)
  if (
    !block ||
    block['deleted_at'] != null ||
    properties.get(block['page_id'] as string)?.get('template')?.['value_text'] === 'true' ||
    properties.get(blockId)?.has('saved_view') ||
    isQueryBlock(block['content'])
  ) {
    return []
  }
  const direct = [...refInclusiveTags(blockId)]
    .map((id) => blocks.get(id))
    .filter((t) => t?.['block_type'] === 'tag' && t['deleted_at'] == null)
  const givers = [...blocks.values()].filter(
    (g) =>
      g['block_type'] === 'tag' &&
      g['deleted_at'] == null &&
      direct.some(
        (d) =>
          d !== undefined &&
          ownerSpaceOf(g) === ownerSpaceOf(d) &&
          (g['id'] === d['id'] ||
            foldAsciiUppercase(d['content'] as string).startsWith(
              foldAsciiUppercase(`${g['content'] as string}/`),
            )),
      ),
  )
  givers.sort(
    (a, b) =>
      compareUtf8Bytes(
        foldAsciiUppercase(a['content'] as string),
        foldAsciiUppercase(b['content'] as string),
      ) || compareUtf8Bytes(a['id'] as string, b['id'] as string),
  )
  const seen = new Set<string>()
  const rows: Record<string, string>[] = []
  for (const g of givers) {
    const list = properties.get(g['id'] as string)?.get('tag_properties')?.['value_list']
    for (const key of Array.isArray(list) ? list : []) {
      if (typeof key !== 'string' || seen.has(key) || properties.get(blockId)?.has(key)) continue
      seen.add(key)
      rows.push({ key, tag_id: g['id'] as string, tag_name: g['content'] as string })
    }
  }
  return rows
}

/** A card's canvas keys, read from the internal ones so a key added there is a card key here too. */
const CANVAS_CARD_KEYS: ReadonlySet<string> = new Set(
  INTERNAL_PROPERTY_KEYS.filter((key) => key.startsWith('canvas_')),
)

export const propertiesHandlers = {
  // Mirrors `pagination::query_by_property`. One `block_properties`
  // (or native-column) row per block; the comparison operator applies to
  // whichever of `valueText` / `valueDate` is given, `neq` also matches a
  // NULL value, `valueDateRange` is `>= from AND < to`, `valueTextIn` is set
  // membership, and the push-downs read the BLOCK: `parent_id IS NOT
  // excludeParentId` (a NULL parent passes), `TRIM(content, space/tab/LF/CR)
  // != ''`, `todo_state IS NULL OR todo_state NOT IN (excludeTodoStates)`.
  // Ordered `b.id ASC`.
  query_by_property: (args) => {
    const a = args as Record<string, unknown>
    // Accept either the `{ request, scope }` wire shape or a flat arg bag.
    const req = (a['request'] as Record<string, unknown>) ?? a
    const key = req['key'] as string
    if (typeof key !== 'string' || key.trim() === '') {
      throw validationRejection('property key must not be empty')
    }
    const valueText = (req['valueText'] as string | null) ?? null
    const valueDate = (req['valueDate'] as string | null) ?? null
    const operator = (req['operator'] as string | null) ?? 'eq'
    const spaceId = readActiveSpaceScope('query_by_property', a)
    const excludeParentId = (req['excludeParentId'] as string | null) ?? null
    const contentNonEmpty = Boolean(req['contentNonEmpty'])
    const blockType = (req['blockType'] as string | null) ?? null
    const valueTextIn = (req['valueTextIn'] as string[] | null) ?? []
    const valueDateRange = (req['valueDateRange'] as [string, string] | null) ?? null
    const excludeTodoStates = (req['excludeTodoStates'] as string[] | null) ?? []
    if (valueText !== null && valueDate !== null) {
      throw validationRejection(
        'query_by_property: at most one of value_text / value_date may be supplied',
      )
    }
    if (valueTextIn.length > 0 && valueText !== null) {
      throw validationRejection(
        'query_by_property: value_text_in and value_text are mutually exclusive',
      )
    }
    const ROW_FIELD_KEYS: Record<string, 'text' | 'date'> = {
      todo_state: 'text',
      priority: 'text',
      due_date: 'date',
      scheduled_date: 'date',
    }
    const rowKind = ROW_FIELD_KEYS[key]
    // SQL `a <op> b` on TEXT: NULL never compares true, except that the
    // non-reserved `neq` predicate is written `IS NULL OR !=`. Only
    // the non-reserved path reaches this with a NULL: the reserved one
    // returns on a NULL column first.
    // A property's date may be a datetime, which a day reads as the local day.
    const compare = (actual: string | null, wanted: string | null, dated = false): boolean => {
      if (wanted === null) return true
      if (actual === null) return operator === 'neq'
      const day = dated ? onLocalDay(operator, actual, wanted) : null
      if (day !== null) return day
      switch (operator) {
        case 'neq': {
          return actual !== wanted
        }
        case 'lt': {
          return actual < wanted
        }
        case 'gt': {
          return actual > wanted
        }
        case 'lte': {
          return actual <= wanted
        }
        case 'gte': {
          return actual >= wanted
        }
        default: {
          return actual === wanted
        }
      }
    }
    const blockPredicates = (b: Record<string, unknown>): boolean => {
      if (b['deleted_at']) return false
      if (ownerSpaceOf(b) !== spaceId) return false
      if (excludeParentId !== null && b['parent_id'] === excludeParentId) return false
      if (contentNonEmpty) {
        const content = b['content'] as string | null | undefined
        if (content == null || content.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '') === '') return false
      }
      if (blockType !== null && b['block_type'] !== blockType) return false
      if (excludeTodoStates.length > 0) {
        const todo = (b['todo_state'] as string | null) ?? null
        if (todo !== null && excludeTodoStates.includes(todo)) return false
      }
      return true
    }
    const inSet = (v: string | null): boolean =>
      valueTextIn.length === 0 || (v !== null && valueTextIn.includes(v))
    const inRange = (v: string | null, dated = false): boolean => {
      if (valueDateRange === null) return true
      if (v === null) return false
      const [from, to] = valueDateRange
      const after = (dated ? onLocalDay('gte', v, from) : null) ?? v >= from
      return after && ((dated ? onLocalDay('lt', v, to) : null) ?? v < to)
    }
    const items = [...blocks.values()].filter((b) => {
      if (!blockPredicates(b)) return false
      if (rowKind !== undefined) {
        // Reserved key: the native column, `WHERE b.<col> IS NOT NULL`.
        const rowValue = (b[key] as string | null | undefined) ?? null
        if (rowValue === null) return false
        const wanted = rowKind === 'date' ? (valueDate ?? valueText) : (valueText ?? valueDate)
        return compare(rowValue, wanted) && inSet(rowValue) && inRange(rowValue)
      }
      const prop = properties.get(b['id'] as string)?.get(key)
      if (!prop) return false
      const text = (prop['value_text'] as string | null | undefined) ?? null
      const date = (prop['value_date'] as string | null | undefined) ?? null
      const unordered = operator === 'eq' || operator === 'neq'
      return (
        (unordered && text !== null && valueText !== null
          ? sameText(spaceId, key, text, valueText) === (operator === 'eq')
          : compare(text, valueText)) &&
        compare(date, valueDate, true) &&
        inSet(text) &&
        inRange(date, true)
      )
    })
    items.sort((x, y) => String(x['id']).localeCompare(String(y['id'])))
    return { items, next_cursor: null, has_more: false, total_count: null }
  },

  set_property: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const key = a['key'] as string
    const v = readSetPropertyValues(a['value'] as Record<string, unknown> | undefined)
    // Mirror the real backend's op-log value validation so contract
    // drift fails e2e/unit instead of storing an invalid value silently. The
    // block's space's definitions apply.
    const defSpace = definitionSpaceOf(blockId)
    assertValidSetPropertyValue(defSpace, key, v.valueText)
    if (v.valueRef !== null) assertSelectOption(defSpace, key, v.valueRef)
    // `validate_set_property`: one value, or none to clear a reserved column.
    const valueCount = Object.values(v).filter((x) => x !== null).length
    if (valueCount > 1 || (valueCount === 0 && RESERVED_PROPERTY_COLUMN[key] === undefined)) {
      throw validationRejection(
        `SetProperty must have exactly 1 non-null value field, found ${valueCount}`,
      )
    }
    v.valueList = checkedListValue(defSpace, blockId, key, v.valueList, valueCount)
    // `validate_set_property`, then `validate_property_value`: every
    // `value_date` is a non-blank calendar day.
    if (v.valueDate !== null) {
      if (v.valueDate.trim() === '') throw validationRejection('set_property.value_date.empty')
      assertValidDateValue(defSpace, key, v.valueDate)
    }
    // `fetch_live_block_in_tx`.
    const target = blocks.get(blockId)
    if (!target) throw notFoundRejection(`block '${blockId}' does not exist`)
    if (target['deleted_at'] != null) {
      throw validationRejection(`block '${blockId}' has been soft-deleted`)
    }
    refuseNewPropertyName(defSpace, key)
    // `read_typed_ref`: text under a `ref` definition is the block
    // it names in the block's space.
    if (
      v.valueText !== null &&
      v.valueRef === null &&
      propertyDefinition(defSpace, key)?.['value_type'] === 'ref'
    ) {
      v.valueRef = resolveRefValue(v.valueText, holderSpaceOf(blockId))
      v.valueText = null
    }
    // Reserved column-backed keys (todo_state/priority/due_date/
    // scheduled_date) are the single source of truth on the block ROW, not
    // block_properties. Route them to the same-named block column and DO NOT
    // add a block_properties row (see `setReservedColumnProperty`). Leaving
    // them in the properties map would double-count them: once on the
    // column, once as a spurious row the backend never writes.
    const reservedChannel = RESERVED_PROPERTY_COLUMN[key]
    if (reservedChannel !== undefined) {
      // Reserved-value validation runs inside setReservedColumnProperty.
      const write = () =>
        setReservedColumnProperty(blockId, key, reservedChannel, v.valueText, v.valueDate)
      // `set_property_inner` routes `todo_state` through `set_todo_state_in_tx`.
      const row =
        key === 'todo_state' ? writeTodoState(blockId, v.valueText, write).result : write()
      return propertiesChanged([blockId], [key], row)
    }
    if (key === 'space')
      return propertiesChanged([blockId], [key], setSpaceProperty(target, v.valueRef))
    return propertiesChanged([blockId], [key], writeTypedPropertyRow(blockId, key, v))
  },

  delete_property: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const key = a['key'] as string
    if (SYSTEM_MANAGED_PROPERTY_KEYS.has(key)) {
      throw validationRejection(`cannot delete system-managed property '${key}'`)
    }
    // `delete_property_core`'s activeness gate, after the key check as there.
    const b = blocks.get(blockId)
    if (!b) throw notFoundRejection(`block '${blockId}' does not exist`)
    if (b['deleted_at'] != null) {
      throw validationRejection(`block '${blockId}' has been soft-deleted`)
    }
    // Reserved column-backed keys clear the block COLUMN (backend
    // routes the delete through `reserved_key_blocks_column` → clears
    // `blocks.<col>`), NOT a block_properties row (which never holds a
    // reserved key). The old handler only touched the properties map, so a
    // reserved-key delete was a silent no-op that left the column set.
    const channel = RESERVED_PROPERTY_COLUMN[key]
    if (channel !== undefined) {
      const fromValue = (b[key] as string | null | undefined) ?? null
      // A key the block does not hold appends nothing.
      if (fromValue === null)
        return propertiesChanged([blockId], [], { block_id: blockId, key, op_refs: [] })
      const start = opLog.length
      b[key] = null
      // `prior` as `held_property_value` records it, which the undo restores.
      pushOp('delete_property', {
        block_id: blockId,
        key,
        prior: valueFieldsOf({ [channel]: fromValue }),
      })
      // `delete_property_core` clears the task stamps with the state.
      if (key === 'todo_state') writeTaskStampTransitions(blockId, fromValue, null)
      // Every op appended, as `capture_op_refs` takes them: undone by these refs, the stamps come back too.
      return propertiesChanged([blockId], [key], {
        block_id: blockId,
        key,
        op_refs: opLog.slice(start).map(({ device_id, seq }) => ({ device_id, seq })),
      })
    }
    // Echoes `(block_id, key)` plus `op_refs`
    // (`WithOps<DeletePropertyResponse>`). Like `delete_property_core`,
    // a key the block does not hold appends nothing.
    const deleted = properties.get(blockId)?.has(key) ? [key] : []
    if (key === 'repeat') {
      for (const bound of REPEAT_RULE_BOUNDS) {
        if (properties.get(blockId)?.has(bound)) deleted.push(bound)
      }
    }
    const opRefs = deleted.map((k) => deletePropertyRow(blockId, k))
    return propertiesChanged([blockId], deleted, { block_id: blockId, key, op_refs: opRefs })
  },

  get_properties: (args) => {
    const a = args as Record<string, unknown>
    // In the order of the primary key's index, as the backend reads them.
    return [...(properties.get(a['blockId'] as string) ?? [])]
      .toSorted(([x], [y]) => compareUtf8Bytes(x, y))
      .map(([, row]) => row)
  },

  // Single-key PK lookup. Returns the row or null.
  get_property: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const key = a['key'] as string
    return properties.get(blockId)?.get(key) ?? null
  },

  // The map is keyed off the ROWS READ, not off the REQUEST:
  // `get_batch_properties_inner` builds it with `map.entry(row.block_id)`, so a
  // requested block that owns no properties is ABSENT from the response rather
  // than present bound to `[]`. Callers that treat a missing key as "unknown,
  // re-fetch" (as opposed to "known to have none") see the two cases
  // differently, so the mock must not manufacture the empty entry.
  get_batch_properties: (args) => {
    const a = args as Record<string, unknown>
    const blockIds = a['blockIds'] as string[]
    const result: Record<string, Record<string, unknown>[]> = {}
    for (const id of blockIds) {
      const rows = [...(properties.get(id)?.values() ?? [])]
      if (rows.length === 0) continue
      result[id] = rows
    }
    return result
  },

  // ---------------------------------------------------------------------------
  // Undo / redo
  // ---------------------------------------------------------------------------

  // `GROUP BY key ORDER BY COUNT(*) DESC, key ASC` over the live
  // blocks of the scope's space, less a canvas's connector keys.
  list_property_keys: (args) => {
    const spaceId = readActiveSpaceScope('list_property_keys', args as Record<string, unknown>)
    const counts = new Map<string, number>()
    for (const [blockId, blockProps] of properties) {
      if (definitionSpaceOf(blockId) !== spaceId) continue
      for (const key of blockProps.keys()) {
        if (key.startsWith(CANVAS_EDGE_KEY_PREFIX)) continue
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    return [...counts.entries()]
      .toSorted((x, y) => y[1] - x[1] || compareUtf8Bytes(x[0], y[0]))
      .map(([key]) => key)
  },

  // Distinct text values for a key on the live blocks of the scope's
  // space, usage-ranked (most-used first), `value ASC` tiebreaker. Mirrors the
  // backend `list_property_values`, surfacing the `value_text` channel and, from a
  // list whose key the holder's space declares text, select or url, or
  // does not declare, each string item, counted with them, once per block
  // however often the list repeats it; never ref ids, dates or numbers.
  list_property_values: (args) => {
    const a = args as Record<string, unknown>
    const key = a['key'] as string
    const spaceId = readActiveSpaceScope('list_property_values', a)
    const counts = new Map<string, number>()
    const count = (value: string): void => {
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    for (const [blockId, blockProps] of properties) {
      if (definitionSpaceOf(blockId) !== spaceId) continue
      const prop = blockProps.get(key)
      const value = prop?.['value_text']
      if (typeof value === 'string') count(value)
      const list = prop?.['value_list']
      if (!Array.isArray(list) || !LIST_VALUE_TYPES_OFFERED.has(listItemType(blockId, key))) {
        continue
      }
      for (const item of new Set(list as unknown[])) if (typeof item === 'string') count(item)
    }
    return [...counts.entries()]
      .toSorted((x, y) => y[1] - x[1] || compareUtf8Bytes(x[0], y[0]))
      .map(([value]) => value)
  },

  // ---------------------------------------------------------------------------
  // Sync / Peer-ref commands
  // ---------------------------------------------------------------------------

  set_todo_state: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const b = liveBlock(blockId)
    const state = (a['state'] as string | null) ?? null
    assertValidReservedPropertyValue('todo_state', 'value_text', state)
    const start = opLog.length
    const { repeatNeedsDate, nextDate } = writeTodoState(
      blockId,
      state,
      (fromState) => {
        b['todo_state'] = state
        // `set_property_in_tx`'s op, as the batch below writes it: there is no `set_todo_state` op.
        pushOp('set_property', {
          block_id: blockId,
          key: 'todo_state',
          value_text: state,
          prior: valueFieldsOf({ value_text: fromState }),
        })
      },
      a['skipOccurrence'] === true,
    )
    // Every op appended, as `capture_op_refs` takes them: the stamps' and the next occurrence's
    // among them.
    return propertiesChanged([blockId], ['todo_state'], {
      ...b,
      ...(repeatNeedsDate && { repeat_needs_date: true }),
      ...(nextDate !== undefined && { next_date: nextDate }),
      op_refs: opLog.slice(start).map(({ device_id, seq }) => ({ device_id, seq })),
    })
  },

  // Batch set/clear todo state. Iterates the
  // input list, sets `b.todo_state` on each live block, and emits a
  // single `set_property` op per affected block (mirrors the
  // backend's per-block op_log entry under one tx). Missing /
  // soft-deleted ids are silently skipped (lenient batch semantic).
  set_todo_state_batch: (args) => {
    const a = args as Record<string, unknown>
    const inputIds = (a['blockIds'] as string[]) ?? []
    if (inputIds.length === 0) {
      throw validationRejection('block_ids list cannot be empty')
    }
    const newState = (a['state'] as string | null) ?? null
    const start = opLog.length
    let updated = 0
    let repeatsSkipped = 0
    const cancelled: string[] = []
    for (const id of inputIds) {
      const b = blocks.get(id)
      if (!b || b['deleted_at']) continue
      const fromState = (b['todo_state'] as string | null) ?? null
      b['todo_state'] = newState
      // `prior` as `set_property_in_tx_with_declaration` records it, which the
      // undo restores: the value the set overwrote, every slot null for none.
      pushOp('set_property', {
        block_id: id,
        key: 'todo_state',
        value_text: newState,
        prior: valueFieldsOf({ value_text: fromState }),
      })
      writeTaskStampTransitions(id, fromState, newState)
      if (newState === 'DONE' && fromState !== 'DONE' && properties.get(id)?.has('repeat')) {
        repeatsSkipped++
      }
      if (newState === 'CANCELLED' && fromState !== newState) cancelled.push(id)
      updated++
    }
    endSeries(cancelled)
    // Every op appended, as `capture_op_refs` takes them: the stamps' among them.
    return propertiesChanged(inputIds, ['todo_state'], {
      updated,
      ...(repeatsSkipped > 0 && { repeats_skipped: repeatsSkipped }),
      op_refs: opLog.slice(start).map(({ device_id, seq }) => ({ device_id, seq })),
    })
  },

  // Batch set/clear an ALLOWLISTED reserved property across N blocks in one
  // tx (mirror of the backend `set_property_batch`). Only
  // `todo_state`/`priority`/`due_date`/`scheduled_date` are accepted — any
  // other key is rejected (the backend allowlist). The op payload's typed
  // value column is routed by key: `todo_state`/`priority` → `value_text`,
  // `due_date`/`scheduled_date` → `value_date`. A `null` value clears the
  // property, emitted as an op with no `value_*` field (matching the
  // single-row clear). Missing / soft-deleted ids are silently skipped
  // (lenient batch semantic); an empty id list is a hard error.
  set_property_batch: (args) => {
    const a = args as Record<string, unknown>
    const inputIds = (a['blockIds'] as string[]) ?? []
    if (inputIds.length === 0) {
      throw validationRejection('block_ids list cannot be empty')
    }
    const key = a['key'] as string
    const value = (a['value'] as string | null) ?? null
    // Allowlist + value-column routing (mirror the backend's reserved keys).
    const valueColumn: Record<string, 'value_text' | 'value_date'> = {
      todo_state: 'value_text',
      priority: 'value_text',
      due_date: 'value_date',
      scheduled_date: 'value_date',
    }
    const column = valueColumn[key]
    if (!column) {
      throw validationRejection(`property key '${key}' is not settable in batch`)
    }
    // Same reserved-value validation the single `set_property` applies
    // (backend validates once for the whole batch: todo_state/priority
    // membership, non-empty dates). A `null` value is a clear and passes.
    assertValidReservedPropertyValue(key, column, value)
    const start = opLog.length
    let updated = 0
    const cancelled: string[] = []
    for (const id of inputIds) {
      const b = blocks.get(id)
      if (!b || b['deleted_at']) continue
      const prior = (b[key] as string | null) ?? null
      // Keep the mock block row in sync so downstream reads observe the set,
      // mirroring the per-key single handlers (todo_state/priority/…).
      b[key] = value
      const op: Record<string, unknown> = {
        block_id: id,
        key,
        prior: valueFieldsOf({ [column]: prior }),
      }
      // `null` → clear: emit no `value_*` field (single-row clear parity).
      if (value !== null) op[column] = value
      pushOp('set_property', op)
      if (key === 'todo_state') {
        writeTaskStampTransitions(id, prior, value)
        if (value === 'CANCELLED' && prior !== value) cancelled.push(id)
      }
      updated++
    }
    endSeries(cancelled)
    return propertiesChanged(inputIds, [key], {
      updated,
      op_refs: opLog.slice(start).map(({ device_id, seq }) => ({ device_id, seq })),
    })
  },

  set_priority: (args) => {
    const a = args as Record<string, unknown>
    assertValidReservedPropertyValue(
      'priority',
      'value_text',
      (a['level'] as string | null) ?? null,
    )
    const b = liveBlock(a['blockId'] as string)
    const fromLevel = (b['priority'] as string | null) ?? null
    b['priority'] = (a['level'] as string | null) ?? null
    const { device_id, seq } = pushOp('set_priority', {
      block_id: a['blockId'],
      level: b['priority'],
      from_level: fromLevel,
    })
    return propertiesChanged([a['blockId'] as string], ['priority'], {
      ...b,
      op_refs: [{ device_id, seq }],
    })
  },

  set_due_date: (args) => {
    const a = args as Record<string, unknown>
    const date = (a['date'] as string | null) ?? null
    if (date !== null) assertValidDateFormat(date)
    const b = liveBlock(a['blockId'] as string)
    const fromDate = (b['due_date'] as string | null) ?? null
    b['due_date'] = date
    const { device_id, seq } = pushOp('set_due_date', {
      block_id: a['blockId'],
      date: b['due_date'],
      from_date: fromDate,
    })
    return propertiesChanged([a['blockId'] as string], ['due_date'], {
      ...b,
      op_refs: [{ device_id, seq }],
    })
  },

  set_scheduled_date: (args) => {
    const a = args as Record<string, unknown>
    const date = (a['date'] as string | null) ?? null
    if (date !== null) assertValidDateFormat(date)
    const b = liveBlock(a['blockId'] as string)
    const fromDate = (b['scheduled_date'] as string | null) ?? null
    b['scheduled_date'] = date
    const { device_id, seq } = pushOp('set_scheduled_date', {
      block_id: a['blockId'],
      date: b['scheduled_date'],
      from_date: fromDate,
    })
    return propertiesChanged([a['blockId'] as string], ['scheduled_date'], {
      ...b,
      op_refs: [{ device_id, seq }],
    })
  },

  // ---------------------------------------------------------------------------
  // Batch count commands
  // ---------------------------------------------------------------------------

  count_agenda_batch_by_source: (args) => {
    const a = args as Record<string, unknown>
    const dates = a['dates'] as string[]
    // `count_agenda_batch_by_source_inner` runs `validate_date_format`
    // over every date before it queries, so a malformed date REFUSES rather
    // than answering an empty map. Only the SHAPE is mirrored here: the
    // backend then hands the string to chrono, which also rejects a
    // calendar-invalid date this regex accepts.
    for (const d of dates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        throw validationRejection(`expected YYYY-MM-DD format with calendar-valid date, got '${d}'`)
      }
    }
    // Honour `scope: SpaceScope` (mirrors
    // `count_agenda_batch_by_source_inner`).
    const spaceId = readActiveSpaceScope('count_agenda_batch_by_source', a)
    const result: Record<string, Record<string, number>> = {}
    for (const dateStr of dates) {
      const sources: Record<string, number> = {}
      for (const b of blocks.values()) {
        if (b['deleted_at'] as string | null) continue
        if (isClosedTaskState(b['todo_state'] as string | null)) continue
        if (ownerSpaceOf(b) !== spaceId) continue
        // ONE source per (date, block): `agenda_cache`'s PK is
        // `(date, block_id)` and `column:due_date` outranks `column:scheduled_date`
        // in `DESIRED_AGENDA_SQL`. Only those two column sources are modelled
        // here. `DESIRED_AGENDA_SQL` also derives `property:<key>` (from any
        // `block_properties.value_date` that is a day, never a datetime) and
        // `tag:<tag_id>`, which this leaves out. A task counts by its due or
        // scheduled date before either, but a line that is no task and has
        // both that day is `property:<key>` on the backend and
        // `column:due_date` here.
        const source =
          b['due_date'] === dateStr
            ? 'column:due_date'
            : b['scheduled_date'] === dateStr
              ? 'column:scheduled_date'
              : null
        if (source !== null) sources[source] = (sources[source] ?? 0) + 1
      }
      if (Object.keys(sources).length > 0) {
        result[dateStr] = sources
      }
    }
    return result
  },

  create_property_def: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = a['spaceId'] as string
    const key = a['key'] as string
    const valueType = a['valueType'] as string
    const options = (a['options'] as string | null) ?? null
    const multiple = a['multiple'] === true
    const description = normalizedDescription(a['description'])
    validatePropertyDefShape(key, valueType, options)
    // `validate_property_def_state`.
    if (multiple && valueType === 'boolean') {
      throw validationRejection(`property '${key}' cannot hold a list of booleans`)
    }
    // INSERT OR IGNORE (`create_property_def_inner`): the space's existing
    // declaration wins untouched, so re-asserting a key under a different
    // value_type answers with the FIRST one rather than overwriting it.
    // Nothing is written, so no op is appended.
    const existing = propertyDefinition(spaceId, key)
    if (existing) return { ...existing, op_refs: [] }
    refuseNewDefinitionKey(spaceId, key)
    const def = {
      key,
      value_type: valueType,
      options,
      created_at: new Date().toISOString(),
      // Left out of a definition that holds one value, as the wire leaves it.
      ...(multiple ? { multiple: true } : {}),
      ...(description === null ? {} : { description }),
    }
    const op = pushPropertyDefOp(spaceId, key, def, null)
    spacePropertyDefs(spaceId).set(key, def)
    // The days and block ids the key held as text become dates and refs.
    retypeKey(spaceId, key, undefined)
    return { ...def, builtin: false, op_refs: [op] }
  },

  list_property_defs: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = a['spaceId'] as string
    return {
      // Paginated; the mock returns every def in one page (the
      // mock fixtures stay small enough that pagination is irrelevant).
      // `key ASC` is the backend's ORDER BY, over the built-ins
      // and the space's rows together; insertion order was the mock's
      // own, and the two differ as soon as defs are declared out of
      // alphabetical order.
      items: [
        ...BUILTIN_PROPERTY_DEFS.map((def) => def.key),
        ...(propertyDefs.get(spaceId)?.keys() ?? []),
      ]
        .toSorted(compareUtf8Bytes)
        .map((key) => propertyDefinition(spaceId, key)),
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
  },

  // Single-key lookup: the built-in, else the space's row, else null.
  get_property_def: (args) => {
    const a = args as Record<string, unknown>
    return propertyDefinition(a['spaceId'] as string, a['key'] as string) ?? null
  },

  update_property_def_options: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = a['spaceId'] as string
    const key = a['key'] as string
    const options = a['options'] as string
    refuseBuiltinKey(key)
    // The backend parses the array BEFORE it looks the key up, so a malformed
    // or empty array on an unknown key is a validation refusal, not NotFound.
    if (parsePropertyDefOptions(options).length === 0) {
      throw validationRejection('options must not be empty')
    }
    const def = propertyDefs.get(spaceId)?.get(key)
    if (!def) throw notFoundRejection(`property definition '${key}'`)
    const valueType = def['value_type'] as string
    if (valueType !== 'select') {
      throw validationRejection(`cannot update options on '${valueType}'-type definition '${key}'`)
    }
    // The same options write nothing, so no op is appended.
    if (def['options'] === options) return { ...def, builtin: false, op_refs: [] }
    const updated = { ...def, options }
    const op = pushPropertyDefOp(spaceId, key, updated, def)
    spacePropertyDefs(spaceId).set(key, updated)
    return { ...updated, builtin: false, op_refs: [op] }
  },

  // `set_property_def_description_inner`: trimmed, a blank one clears it, and the description it
  // already has appends nothing.
  set_property_def_description: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = a['spaceId'] as string
    const key = a['key'] as string
    refuseBuiltinKey(key)
    const def = propertyDefs.get(spaceId)?.get(key)
    if (!def) throw notFoundRejection(`property definition '${key}'`)
    const description = normalizedDescription(a['description'])
    if (((def['description'] as string | undefined) ?? null) === description) {
      return { ...def, builtin: false, op_refs: [] }
    }
    const { description: _held, ...rest } = def
    const updated = description === null ? rest : { ...rest, description }
    const op = pushPropertyDefOp(spaceId, key, updated, def)
    spacePropertyDefs(spaceId).set(key, updated)
    return { ...updated, builtin: false, op_refs: [op] }
  },

  delete_property_def: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = a['spaceId'] as string
    const key = a['key'] as string
    refuseBuiltinKey(key)
    // A definition a block of the space still holds a value under is refused
    // rather than orphaning the rows, in the backend's words: the Settings
    // screen shows them. Trashed blocks count, as `blocks.space_id` keeps
    // them in the space.
    const inUse = [...properties.entries()].filter(([blockId, perBlock]) => {
      const block = blocks.get(blockId)
      if (!perBlock.has(key) || !block) return false
      return ((block['space_id'] as string | null) ?? ownerSpaceOf(block)) === spaceId
    }).length
    if (inUse > 0) {
      throw validationRejection(
        `Can't delete '${key}': ${inUse} block(s) still use it. Remove the property from them first.`,
      )
    }
    const defs = propertyDefs.get(spaceId)
    const def = defs?.get(key)
    if (!defs || !def) throw notFoundRejection(`property definition '${key}'`)
    const op = pushPropertyDefOp(spaceId, key, null, def)
    defs.delete(key)
    return { ...def, builtin: false, op_refs: [op] }
  },

  // `commands/property_keys.rs`; the logic is in `property-keys.ts`,
  // which the undo of either op shares.
  rename_property_key: (args) => {
    const a = args as Record<string, unknown>
    const [spaceId, oldKey, newKey] = [a['spaceId'], a['oldKey'], a['newKey']] as [
      string,
      string,
      string,
    ]
    return withTagKeyMoved(renamePropertyKey(spaceId, oldKey, newKey), spaceId, oldKey, newKey)
  },

  // `commands/property_options.rs`; the logic is in `property-keys.ts`.
  rename_property_option: (args) => {
    const a = args as Record<string, unknown>
    return renamePropertyOption(
      a['spaceId'] as string,
      a['key'] as string,
      a['oldOption'] as string,
      a['newOption'] as string,
    )
  },

  preview_property_merge: (args) => {
    const a = args as Record<string, unknown>
    return previewPropertyMerge(
      a['spaceId'] as string,
      a['fromKey'] as string,
      a['intoKey'] as string,
    )
  },

  merge_property_key: (args) => {
    const a = args as Record<string, unknown>
    const [spaceId, fromKey, intoKey] = [a['spaceId'], a['fromKey'], a['intoKey']] as [
      string,
      string,
      string,
    ]
    const counts = a['acknowledged'] as PropertyMergeCounts
    const merged = mergePropertyKey(spaceId, fromKey, intoKey, counts)
    return withTagKeyMoved(merged, spaceId, fromKey, intoKey)
  },

  // `commands/property_types.rs`; the logic is in
  // `property-type-change.ts`.
  preview_property_type_change: (args) => {
    const a = args as Record<string, unknown>
    return previewPropertyTypeChange(a['spaceId'] as string, a['key'] as string, typeTarget(a))
  },

  list_property_type_change_values: (args) => {
    const a = args as Record<string, unknown>
    const limit = pageRequestLimit(a['limit'])
    const rows = propertyTypeChangeValues(
      a['spaceId'] as string,
      a['key'] as string,
      typeTarget(a),
      a['kind'] as string,
    )
    return paginateKeyset(rows, (row) => [row['block_id'] as string], limit, a['cursor'], null, [])
  },

  change_property_type: (args) => {
    const a = args as Record<string, unknown>
    return changePropertyType(
      a['spaceId'] as string,
      a['key'] as string,
      typeTarget(a),
      a['acknowledged'] as PropertyTypeChangeCounts,
    )
  },

  // `count_property_usage_inner`: per key of the space's vocabulary (its own
  // definitions and the built-ins but `space` and `is_space`), the LIVE blocks
  // of the space holding a value, the column-backed keys read off the block
  // row, and its values that don't fit it. Key-ordered.
  count_property_usage: (args) => {
    const spaceId = (args as Record<string, unknown>)['spaceId'] as string
    // The backend's `spaces` registry: a block flagged `is_space`, or a space a
    // block belongs to (the conformance harness space has no block here).
    const registered =
      properties.get(spaceId)?.get('is_space')?.['value_text'] === 'true' ||
      [...blocks.values()].some((b) => b['space_id'] === spaceId)
    if (!registered) throw notFoundRejection(`space '${spaceId}'`)
    const live = [...blocks.values()].filter(
      (b) =>
        b['deleted_at'] == null &&
        ((b['space_id'] as string | null) ?? ownerSpaceOf(b)) === spaceId,
    )
    const held = (key: string): number => {
      if (key in RESERVED_PROPERTY_COLUMN) return live.filter((b) => b[key] != null).length
      return live.filter((b) => properties.get(b['id'] as string)?.has(key)).length
    }
    return [
      ...new Set([
        ...BUILTIN_PROPERTY_DEFS.map((def) => def.key).filter(
          (key) => key !== 'space' && key !== 'is_space',
        ),
        ...(propertyDefs.get(spaceId)?.keys() ?? []),
      ]),
    ]
      .toSorted(compareUtf8Bytes)
      .map((key) => Object.assign({ key, count: held(key) }, unfitCounts(spaceId, key)))
  },

  // `commands/property_unfit.rs`; the logic is in `property-unfit.ts`.
  list_unfit_property_values: (args) => {
    const a = args as Record<string, unknown>
    const limit = pageRequestLimit(a['limit'])
    const rows = unfitValues(a['spaceId'] as string, a['key'] as string)
    return paginateKeyset(rows, (row) => [row['block_id'] as string], limit, a['cursor'], null, [])
  },

  remove_unfit_property_values: (args) => {
    const a = args as Record<string, unknown>
    return removeUnfitPropertyValues(
      a['spaceId'] as string,
      a['key'] as string,
      a['acknowledged'] as PropertyUnfitCounts,
    )
  },

  add_unfit_values_to_options: (args) => {
    const a = args as Record<string, unknown>
    return addUnfitValuesToOptions(a['spaceId'] as string, a['key'] as string)
  },

  // Grouped by the value as shown, paged by it in byte order.
  list_distinct_unfit_property_values: (args) => {
    const a = args as Record<string, unknown>
    const limit = pageRequestLimit(a['limit'])
    const rows = distinctUnfitValues(a['spaceId'] as string, a['key'] as string)
    return paginateKeyset(rows, (row) => [row['value'] as string], limit, a['cursor'], null, [])
  },

  convert_unfit_property_values: (args) => {
    const a = args as Record<string, unknown>
    return convertUnfitPropertyValues(
      a['spaceId'] as string,
      a['key'] as string,
      a['replacements'] as UnfitValueReplacement[],
    )
  },

  preview_unfit_property_move: (args) => {
    const a = args as Record<string, unknown>
    return previewUnfitPropertyMove(
      a['spaceId'] as string,
      a['key'] as string,
      a['intoKey'] as string,
    )
  },

  move_unfit_property_values: (args) => {
    const a = args as Record<string, unknown>
    return moveUnfitPropertyValues(
      a['spaceId'] as string,
      a['key'] as string,
      a['intoKey'] as string,
      a['acknowledged'] as UnfitMoveCounts,
    )
  },

  // `commands/tag_properties.rs`.
  list_suggested_properties: (args) =>
    suggestedProperties((args as Record<string, unknown>)['blockId'] as string),

  // `commands/tag_references.rs`.
  list_referencing_keys: (args) => {
    const pageId = (args as { pageId: string }).pageId
    const page = blocks.get(pageId)
    const spaceId = page === undefined ? null : ownerSpaceOf(page)
    const keys = new Set<string>()
    for (const b of blocks.values()) {
      if (!isQueriedRow(b, spaceId)) continue
      for (const [key, row] of properties.get(b['id'] as string) ?? []) {
        const list = row['value_list']
        const def = propertyDefinition(spaceId, key)
        const listed =
          def?.['value_type'] === 'ref' &&
          def['multiple'] === true &&
          Array.isArray(list) &&
          list.includes(pageId)
        const held = row['value_ref'] === pageId || listed
        if (held) keys.add(key)
      }
    }
    const listing = (key: string) =>
      [...blocks.values()]
        .filter((tag) => {
          const listed = properties.get(tag['id'] as string)?.get('tag_properties')?.['value_list']
          return (
            tag['block_type'] === 'tag' &&
            tag['deleted_at'] == null &&
            ownerSpaceOf(tag) === spaceId &&
            Array.isArray(listed) &&
            listed.includes(key)
          )
        })
        .map((tag) => tag['content'] as string)
        .toSorted((a, b) => compareUtf8Bytes(foldAsciiUppercase(a), foldAsciiUppercase(b)))
    return [...keys].toSorted(compareUtf8Bytes).map((key) => ({ key, tags: listing(key) }))
  },

  list_reference_classes: (args) => {
    const { spaceId, key } = args as { spaceId: string; key: string }
    return [...blocks.values()]
      .filter((tag) => {
        const taken = properties.get(tag['id'] as string)?.get('tag_referenced_by')?.['value_list']
        return (
          tag['block_type'] === 'tag' &&
          tag['deleted_at'] == null &&
          ownerSpaceOf(tag) === spaceId &&
          Array.isArray(taken) &&
          taken.includes(key)
        )
      })
      .map((tag) => ({
        tag_id: tag['id'] as string,
        name: tag['content'] as string,
        page_ids: taggedBlockIds(tag['id'] as string, true).filter(
          (id) => blocks.get(id)?.['block_type'] === 'page',
        ),
      }))
      .toSorted(
        (a, b) =>
          compareUtf8Bytes(foldAsciiUppercase(a.name), foldAsciiUppercase(b.name)) ||
          compareUtf8Bytes(a.tag_id, b.tag_id),
      )
  },

  preview_set_property_on_tagged_blocks: (args) =>
    planTaggedWrite((args as Record<string, unknown>)['write'] as Record<string, unknown>).counts,

  set_property_on_tagged_blocks: (args) => {
    const a = args as Record<string, unknown>
    const { key, v, counts, targets } = planTaggedWrite(a['write'] as Record<string, unknown>)
    const acknowledged = a['acknowledged'] as TaggedWriteCounts
    if (counts.added !== acknowledged.added || counts.changed !== acknowledged.changed) {
      throw appErrorRejection({
        kind: 'validation',
        code: 'UnacknowledgedPropertyLoss',
        message: `${counts.added} block(s) would now get '${key}' and ${counts.changed} value(s) would change; look again`,
      })
    }
    if (targets.length > MAX_REVERT_OPS) {
      throw validationRejection(
        `setting '${key}' on ${targets.length} blocks is more than one undo can take back (maximum is ${MAX_REVERT_OPS})`,
      )
    }
    const opRefs = targets.map((id) => {
      const op = writePropertyRow(id, key, {
        value_text: v.valueText,
        value_num: v.valueNum,
        value_date: v.valueDate,
        value_ref: v.valueRef,
        value_bool: v.valueBool === null ? null : v.valueBool ? 1 : 0,
        ...listField({ value_list: v.valueList }),
      })
      return { device_id: op.device_id, seq: op.seq }
    })
    return { ...counts, op_refs: opRefs }
  },

  // Mirror of `set_canvas_properties_inner`: the marker on a page,
  // every other canvas key on a content block, as text; `null` removes a key
  // the block holds. A gone or trashed block is skipped, and one refused write
  // fails the whole call.
  set_canvas_properties: allOrNothing((args) => {
    const writes = ((args as Record<string, unknown>)['writes'] ?? []) as Array<{
      blockId: string
      key: string
      value: string | null
    }>
    if (writes.length === 0) throw validationRejection('writes list cannot be empty')
    const opRefs: Array<{ device_id: string; seq: number }> = []
    for (const { blockId, key, value } of writes) {
      const kind =
        key === 'canvas'
          ? 'page'
          : CANVAS_CARD_KEYS.has(key) || key.startsWith(CANVAS_EDGE_KEY_PREFIX)
            ? 'content'
            : null
      if (kind === null) throw validationRejection(`'${key}' is not a canvas property key`)
      const b = blocks.get(blockId)
      if (!b || b['deleted_at'] != null) continue
      if (b['block_type'] !== kind) {
        throw validationRejection(
          `'${key}' can only be set on a ${kind} block; block '${blockId}' is a '${String(b['block_type'])}' block`,
        )
      }
      if (value !== null) {
        const op = writePropertyRow(blockId, key, { value_text: value })
        opRefs.push({ device_id: op.device_id, seq: op.seq })
      } else if (properties.get(blockId)?.has(key)) {
        opRefs.push(deletePropertyRow(blockId, key))
      }
    }
    return { op_refs: opRefs }
  }),

  // ---------------------------------------------------------------------------
  // Peer name update
  // ---------------------------------------------------------------------------

  // Stub returns empty so scope is a no-op today. If this
  // becomes a real handler, mirror `list_projected_agenda_inner`'s
  // `SpaceScope` filter (see `src-tauri/src/commands/agenda.rs`).
  list_projected_agenda: returnEmptyPage,

  // ---------------------------------------------------------------------------
  // OS notifications
  // ---------------------------------------------------------------------------

  // Mirrors `commands::notifier::notify_task` — rejects a blank title with a
  // validation error, otherwise resolves void (the mock has no OS to dispatch
  // to). See `src-tauri/src/commands/notifier.rs::prepare_notification`.
  notify_task: (args) => {
    const a = args as { notification?: { title?: unknown } }
    const title = typeof a.notification?.title === 'string' ? a.notification.title : ''
    if (title.trim() === '') {
      throw appErrorRejection({
        kind: 'validation',
        message: 'notification title must not be empty',
      })
    }
    return undefined
  },

  // Mirrors `reminders::get_settings` / `set_settings`: device-local
  // preferences in `app_settings`, defaults off / 09:00, `HH:MM` validated.
  // Read through the `appSettings` rows rather than a module-local struct so
  // a fixture's `seed.app_settings` section reaches it.
  get_reminder_settings: () => ({
    enabled: appSettings.get(REMINDERS_ENABLED_KEY) === '1',
    time: appSettings.get(REMINDERS_TIME_KEY) ?? '09:00',
  }),

  set_reminder_settings: (args) => {
    const a = args as { settings?: { enabled?: unknown; time?: unknown } }
    const enabled = a.settings?.enabled === true
    const time = typeof a.settings?.time === 'string' ? a.settings.time : ''
    // `NaiveTime::parse_from_str(_, "%H:%M")`, which takes ONE OR TWO digits
    // per field: the backend accepts `7:30` as readily as `07:30`, so a
    // zero-padded-only shape check would refuse input the backend stores.
    // `99:99` is still out — the fields are range-checked, not just counted.
    const hhmm = /^(\d{1,2}):(\d{1,2})$/.exec(time)
    const hour = hhmm ? Number(hhmm[1]) : Number.NaN
    const minute = hhmm ? Number(hhmm[2]) : Number.NaN
    if (!hhmm || hour > 23 || minute > 59) {
      throw appErrorRejection({
        kind: 'validation',
        message: `reminder time must be HH:MM, got ${JSON.stringify(time)}`,
      })
    }
    appSettings.set(REMINDERS_ENABLED_KEY, enabled ? '1' : '0')
    appSettings.set(REMINDERS_TIME_KEY, time)
    return undefined
  },

  // Android alone calls it, and there is no AlarmManager here to hand one to.
  hand_over_reminders: () => [],
  // Mirrors `reminders::set_text`: refuses a blank (trimmed) string.
  set_reminder_text: (args) => {
    const a = args as { text?: { channelName?: unknown; dueToday?: unknown } }
    const channelName = typeof a.text?.channelName === 'string' ? a.text.channelName : ''
    const dueToday = typeof a.text?.dueToday === 'string' ? a.text.dueToday : ''
    if (channelName.trim() === '' || dueToday.trim() === '') {
      throw appErrorRejection({ kind: 'validation', message: 'reminder text must not be blank' })
    }
    appSettings.set(REMINDERS_CHANNEL_NAME_KEY, channelName)
    appSettings.set(REMINDERS_DUE_TODAY_KEY, dueToday)
    return undefined
  },

  // Mirrors `tray::keep_running` / `set_keep_running` where the icon can be
  // made; a browser has no tray to fail.
  get_keep_running: () => appSettings.get(KEEP_RUNNING_KEY) === '1',

  set_keep_running: (args) => {
    const a = args as { enabled?: unknown }
    appSettings.set(KEEP_RUNNING_KEY, a.enabled === true ? '1' : '0')
    return undefined
  },

  // ---------------------------------------------------------------------------
  // Draft autosave
  // ---------------------------------------------------------------------------
} satisfies Pick<
  TypedHandlers,
  | 'query_by_property'
  | 'set_property'
  | 'delete_property'
  | 'get_properties'
  | 'get_property'
  | 'get_batch_properties'
  | 'list_property_keys'
  | 'list_property_values'
  | 'set_todo_state'
  | 'set_todo_state_batch'
  | 'set_property_batch'
  | 'set_priority'
  | 'set_due_date'
  | 'set_scheduled_date'
  | 'count_agenda_batch_by_source'
  | 'create_property_def'
  | 'list_property_defs'
  | 'get_property_def'
  | 'update_property_def_options'
  | 'set_property_def_description'
  | 'delete_property_def'
  | 'count_property_usage'
  | 'rename_property_key'
  | 'rename_property_option'
  | 'preview_property_merge'
  | 'merge_property_key'
  | 'preview_property_type_change'
  | 'list_property_type_change_values'
  | 'change_property_type'
  | 'list_unfit_property_values'
  | 'remove_unfit_property_values'
  | 'add_unfit_values_to_options'
  | 'list_distinct_unfit_property_values'
  | 'convert_unfit_property_values'
  | 'preview_unfit_property_move'
  | 'move_unfit_property_values'
  | 'list_suggested_properties'
  | 'list_reference_classes'
  | 'list_referencing_keys'
  | 'preview_set_property_on_tagged_blocks'
  | 'set_property_on_tagged_blocks'
  | 'set_canvas_properties'
  | 'list_projected_agenda'
  | 'notify_task'
  | 'get_reminder_settings'
  | 'set_reminder_settings'
  | 'set_reminder_text'
  | 'hand_over_reminders'
  | 'get_keep_running'
  | 'set_keep_running'
>
