/**
 * property-save-utils — shared save / delete logic for property editors.
 *
 * Used by both PagePropertyTable and BlockPropertyDrawer to eliminate
 * duplicated type-based dispatch and validation when saving properties.
 */

import { unwrap } from '@/lib/app-error'
import type {
  OpRef,
  PageResponse,
  PropertyDefinition,
  PropertyList,
  PropertyRow,
} from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { getTodayString } from '@/lib/date-utils'
import { parseDatetimeInput } from '@/lib/datetime-value'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { paginationLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { TASK_STATES } from '@/lib/task-states'

/** Ergonomic single-value-field param shape produced by
 *  {@link buildPropertyParams} and reshaped at the call site into
 *  `commands.setProperty`'s positional `(blockId, key, values)` form.
 *
 *  Declared HERE rather than in `useBlockPropertyIpc`, which consumes it: the
 *  tier ratchet runs lib < hooks, so the hook can import this and not the
 *  reverse. One declaration either way — a hand-synced copy is what dropped
 *  `valueBool` on the way to the backend. */
export interface SetPropertyParams {
  blockId: string
  key: string
  valueText?: string | null | undefined
  valueNum?: number | null | undefined
  valueDate?: string | null | undefined
  valueRef?: string | null | undefined
  valueBool?: boolean | null | undefined
}

export type BuildResult =
  | { ok: true; params: SetPropertyParams }
  | { ok: false; error: 'invalidNumber' | 'invalidDatetime' }

/** A built-in property definition: fixed in code, the same in every vault. */
export interface BuiltinPropertyDef {
  key: string
  value_type: string
  options: readonly string[] | null
}

/**
 * The built-in property definitions, which nothing can create, edit
 * or delete. Mirrors `BUILTIN_PROPERTY_DEFS` in
 * `src-tauri/agaric-store/src/op.rs`, pinned by
 * `property-save-utils-rust-parity.test.ts`.
 */
export const BUILTIN_PROPERTY_DEFS: readonly BuiltinPropertyDef[] = [
  { key: 'todo_state', value_type: 'select', options: TASK_STATES },
  { key: 'priority', value_type: 'select', options: PRIORITY_LEVELS },
  { key: 'due_date', value_type: 'date', options: null },
  { key: 'scheduled_date', value_type: 'date', options: null },
  { key: 'created_at', value_type: 'date', options: null },
  { key: 'completed_at', value_type: 'date', options: null },
  { key: 'repeat', value_type: 'text', options: null },
  { key: 'repeat-until', value_type: 'date', options: null },
  { key: 'repeat-count', value_type: 'number', options: null },
  { key: 'repeat-seq', value_type: 'number', options: null },
  { key: 'repeat-origin', value_type: 'text', options: null },
  { key: 'space', value_type: 'ref', options: null },
  { key: 'is_space', value_type: 'select', options: ['true'] },
  { key: 'listStyle', value_type: 'select', options: ['bullet', 'ordered'] },
  { key: 'meeting_date', value_type: 'date', options: null },
]

/**
 * The built-in keys, whose definitions cannot be deleted or edited. Mirrors
 * `is_builtin_property_key` in `src-tauri/agaric-store/src/op.rs`.
 */
export const NON_DELETABLE_PROPERTIES: ReadonlySet<string> = new Set(
  BUILTIN_PROPERTY_DEFS.map((def) => def.key),
)

/**
 * The built-ins the app manages itself, which the add-property pickers, the
 * sort picker and query columns leave out. `meeting_date` is the one
 * built-in a user sets by hand, so those surfaces offer it like their own keys.
 */
export const APP_MANAGED_BUILTIN_KEYS: ReadonlySet<string> = new Set(
  BUILTIN_PROPERTY_DEFS.map((def) => def.key).filter((key) => key !== 'meeting_date'),
)

/**
 * The keys `delete_property` refuses: those only state transitions and
 * recurrence write, and `space`, which a page or tag only moves between.
 * Mirrors `SYSTEM_MANAGED_PROPERTY_KEYS` in
 * `src-tauri/src/commands/properties.rs`; every other property, the repeat
 * rule included, is the user's to remove.
 */
export const SYSTEM_MANAGED_PROPERTY_KEYS: ReadonlySet<string> = new Set([
  'created_at',
  'completed_at',
  'repeat-seq',
  'repeat-origin',
  'space',
])

/**
 * The keys `delete_property` removes with `repeat`, those the block holds.
 * Mirrors `REPEAT_RULE_BOUNDS` in `src-tauri/src/commands/properties.rs`.
 */
export const REPEAT_RULE_BOUNDS: ReadonlySet<string> = new Set([
  'repeat-until',
  'repeat-count',
  'repeat-seq',
])

/**
 * Keys that live in a dedicated column on `blocks` and can therefore never be
 * a `block_properties` row. Mirrors `COLUMN_BACKED_PROPERTY_KEYS` in
 * `src-tauri/agaric-store/src/op.rs` (the four reserved keys plus `space`).
 *
 * Distinct from {@link NON_DELETABLE_PROPERTIES}, which mirrors
 * `is_builtin_property_key` (every built-in definition) — the two sets overlap
 * but mean different things, and `delete_property` explicitly ALLOWS the
 * reserved keys and the recurrence rule while refusing the other lifecycle
 * ones.
 */
const COLUMN_BACKED_PROPERTY_KEYS = new Set([
  'todo_state',
  'priority',
  'due_date',
  'scheduled_date',
  'space',
])

/** The `value_type`s `create_property_def_inner` accepts. */
const DEFINABLE_VALUE_TYPES = new Set([
  'text',
  'number',
  'date',
  'datetime',
  'select',
  'ref',
  'boolean',
  'url',
])

/**
 * Types with no valid empty initializer: the backend refuses an empty
 * `value_text` (and, for `select`, any value outside the options), and a
 * `ref` with no target is a row with no value, which it refuses too.
 * `url` is text on the wire, so it is one of them.
 */
const DRAFT_ROW_VALUE_TYPES: ReadonlySet<string> = new Set(['text', 'select', 'url', 'ref'])

/**
 * Whether adding a property of `def` opens a local draft row instead of
 * init-persisting a placeholder: a type with no valid
 * empty value, or a definition that holds several values, whose
 * empty list is no value either. A ref's draft writes once its picker picks
 * a page, a list's once its first item is added.
 */
export function opensDraftRow(def: Pick<PropertyDefinition, 'value_type' | 'multiple'>): boolean {
  return def.multiple === true || DRAFT_ROW_VALUE_TYPES.has(def.value_type)
}

/**
 * The `property_definitions` row a KEY RENAME should carry over to the new
 * key, or `null` when there is nothing safe to carry.
 *
 * `set_property` never inserts a definition row, so renaming `estimate` →
 * `effortPoints` left the new key undeclared: `getPropertyDef` missed, the
 * chip editor's `valueType` fell back to `'text'`, and the NEXT inline edit
 * re-flattened the `value_num` the rename had just carried across. The
 * rename therefore carries the DEFINITION alongside the value — it copies a
 * declaration the user already made, rather than inventing one, so a key that
 * was genuinely untyped stays untyped (`null` here).
 *
 * The declared type is only copied when it AGREES with the column actually
 * being carried, mirroring `validate_property_value`'s step-4 matrix in
 * `agaric-engine/src/block_ops.rs`. On drift (a `number` declaration over a
 * row holding `value_text`) copying the declaration would make the engine
 * reject the rename's own write, turning a working rename into a failure; the
 * copy is skipped instead and the rename proceeds exactly as before.
 *
 * `options` are copied for `select` only — `create_property_def_inner`
 * rejects them for every other type, and rejects a `select` without them (or
 * with an empty one). A `select` declaration is additionally checked against
 * step 5 of the same engine function: an options array that no longer contains
 * the value being carried (or that will not parse) would make the engine reject
 * the rename's write just as surely as a type mismatch, so it is not copied.
 */
export function carriedRenameDefinition(
  oldDef: { value_type: string; options: string | null; multiple?: boolean } | null | undefined,
  oldRow: PropertyRow,
): { valueType: string; options: string | null; multiple?: true } | null {
  if (!oldDef || !DEFINABLE_VALUE_TYPES.has(oldDef.value_type)) return null
  // A list is taken only by a definition that holds several values,
  // and such a definition takes nothing else.
  if ((oldDef.multiple === true) !== (oldRow.value_list != null)) return null
  if (oldRow.value_list != null) return carriedListDefinition(oldDef, oldRow.value_list)
  const hasText = oldRow.value_text != null
  const hasRef = oldRow.value_ref != null
  // Same shape as the engine's `type_matches`: `text`/`select` accept a ref
  // too (a text-declared key may legitimately hold a block reference).
  const agrees = ((): boolean => {
    switch (oldDef.value_type) {
      case 'text':
      case 'select': {
        return hasText || hasRef
      }
      // A URL is text, never a block reference — hence no `hasRef` arm.
      case 'url': {
        return hasText
      }
      case 'ref': {
        return hasRef
      }
      case 'number': {
        return oldRow.value_num != null
      }
      case 'date':
      case 'datetime': {
        return oldRow.value_date != null
      }
      case 'boolean': {
        return oldRow.value_bool != null
      }
      default: {
        return false
      }
    }
  })()
  if (!agrees) return null
  if (oldDef.value_type === 'select') {
    // Step 5 of `validate_property_value`, not just step 4: a `select`
    // declaration with an options array ALSO constrains `value_text` to be one
    // of the listed options, and malformed options JSON is itself a rejection
    // ("has malformed options JSON"). A select definition without an options
    // array is not creatable either. The options list can drift away from a
    // stored value after the fact (the Properties tab edits options in place,
    // and import/MCP writes can predate the declaration), so copying such a
    // declaration would make the engine reject the rename's own write — the
    // exact failure the step-4 check above exists to avoid. Skip the copy.
    const allowed = selectOptionsOf(oldDef.options)
    if (allowed === null) return null
    if (oldRow.value_text != null && !allowed.includes(oldRow.value_text)) return null
    return { valueType: 'select', options: oldDef.options }
  }
  return { valueType: oldDef.value_type, options: null }
}

/**
 * {@link carriedRenameDefinition} for a list: a select's every item must be
 * one of its options, as `validate_list_value` holds them; the engine holds
 * each item to the type, so the type itself always agrees.
 */
function carriedListDefinition(
  oldDef: { value_type: string; options: string | null },
  items: PropertyList,
): { valueType: string; options: string | null; multiple: true } | null {
  if (oldDef.value_type !== 'select') {
    return { valueType: oldDef.value_type, options: null, multiple: true }
  }
  const allowed = selectOptionsOf(oldDef.options)
  if (allowed === null || !items.every((item) => allowed.includes(item))) return null
  return { valueType: 'select', options: oldDef.options, multiple: true }
}

/** A select's options, or null when they are not a non-empty JSON array of strings. */
function selectOptionsOf(options: string | null): unknown[] | null {
  if (options == null) return null
  let allowed: unknown
  try {
    allowed = JSON.parse(options)
  } catch {
    return null
  }
  if (!Array.isArray(allowed) || allowed.length === 0) return null
  return allowed.every((o) => typeof o === 'string') ? allowed : null
}

/**
 * Whether a KEY RENAME may create a `property_definitions` row for `newKey`.
 *
 * The declaration has to be written BEFORE the value — the engine validates
 * the payload shape against it (`validate_property_value` step 4) — so
 * "create it afterwards" is not on the table, and the value write can still
 * fail after the declaration lands: the block soft-deleted concurrently, a
 * `ref` whose target sits in another space, a `repeat` rule the command
 * boundary rejects, a plain IPC failure. Whatever the reason, the rename did
 * not happen and the declaration must not survive it.
 *
 * A compensating delete alone cannot deliver that.
 * `delete_property_def_inner` (`src-tauri/src/commands/properties.rs`)
 * refuses to remove a definition while ANY `block_properties` row references
 * the key, and refuses every `is_builtin_property_key` outright. The case
 * where the leftover hurts most — a key other blocks already use — is
 * precisely the case the delete refuses, so the cleanup would be missing
 * exactly where it is needed. Worse, that state is not reachable only on
 * failure: declaring an in-use free-text key as `number` on a SUCCESSFUL
 * rename makes every other block's value un-writable and cannot be undone
 * from the UI.
 *
 * Hence the rule is narrower than "clean up afterwards": only declare what
 * could be taken back, established BEFORE anything is written.
 *
 * - Builtin (`NON_DELETABLE_PROPERTIES`) and column-backed keys —
 *   `create_property_def` refuses a built-in key outright, and a
 *   column-backed key's shape is fixed by the `blocks` column.
 * - A key that is ALREADY declared in `spaceId` — `create_property_def` is
 *   INSERT OR IGNORE, so nothing would be created anyway, and the existing row is the
 *   user's, never this rename's to withdraw.
 * - A key a live block of `spaceId` already holds a value for, of any type:
 *   `query_by_property` with only `key` set. Definitions are per space,
 * so a key another space uses is no reason to decline.
 *
 * Skipping the copy costs only the key rename's copy: the renamed key stays
 * undeclared, exactly as before that fix, and the VALUE still carries over
 * untouched. The probe does not see blocks in the Trash; that remainder is
 * what the caller's compensating delete is for.
 *
 * Since `create_property_def` grew an in-use probe of its own, this
 * is no longer the only thing between a rename and a declaration over
 * someone else's values. The backend probe runs inside the insert's
 * `BEGIN IMMEDIATE`, so it closes both gaps this one has by construction:
 * the TOCTOU between the read pool and the write pool, and trashed holders.
 * This check stays because it is strictly broader — it also declines
 * already-declared keys, which the backend accepts by design — and because
 * declining locally saves a round-trip whose only possible outcome is a
 * rejection.
 *
 * Throws whatever the two lookups throw; the caller treats a failed
 * pre-flight like a failed copy (best-effort, rename proceeds).
 */
export async function renameMayDeclareKey(spaceId: string, newKey: string): Promise<boolean> {
  if (NON_DELETABLE_PROPERTIES.has(newKey) || COLUMN_BACKED_PROPERTY_KEYS.has(newKey)) return false
  if (unwrap(await commands.getPropertyDef(spaceId, newKey)) != null) return false
  const holders = unwrap(
    await commands.queryByProperty(
      {
        key: newKey,
        valueText: null,
        valueDate: null,
        operator: null,
        cursor: null,
        limit: paginationLimit(1),
        excludeParentId: null,
        contentNonEmpty: null,
        blockType: null,
        valueTextIn: null,
        valueDateRange: null,
        excludeTodoStates: null,
      },
      requireActiveScope(spaceId),
    ),
  )
  return holders.items.length === 0
}

/**
 * Build the type-appropriate `setProperty` params for initializing a
 * newly-added property. A definition {@link opensDraftRow} names has no valid
 * initializer and answers `null`: every caller opens a draft row for it
 * first, and an empty `value_text`, a null ref or a scalar under a list
 * definition here would be the init the backend refuses.
 */
export function buildInitParams(
  blockId: string,
  def: PropertyDefinition,
): SetPropertyParams | null {
  if (def.multiple === true) return null
  switch (def.value_type) {
    case 'number': {
      return { blockId, key: def.key, valueNum: 0 }
    }
    case 'date': {
      // Local calendar day (matches getTodayString / formatDate used
      // everywhere else); `toISOString()` would be UTC → off-by-one for
      // users in negative-offset timezones.
      return { blockId, key: def.key, valueDate: getTodayString() }
    }
    case 'datetime': {
      // The current minute, as the canonical UTC value.
      return { blockId, key: def.key, valueDate: `${new Date().toISOString().slice(0, 16)}Z` }
    }
    case 'boolean': {
      // A freshly-added boolean property defaults to false.
      return { blockId, key: def.key, valueBool: false }
    }
    default: {
      return null
    }
  }
}

/** A typed number, its decimal point a dot or one comma; `null` for text that is no number. */
export function readNumber(text: string): number | null {
  const typed = text.trim()
  if (typed === '') return null
  const number = Number(typed.includes('.') ? typed : typed.replace(',', '.'))
  return Number.isFinite(number) ? number : null
}

/**
 * Build setProperty params based on the property value type.
 *
 * Handles number validation and type-appropriate field mapping.
 * Returns `{ ok: false, error: 'invalidNumber' }` when the raw value
 * looks non-empty but cannot be parsed as a number, and `'invalidDatetime'`
 * when a datetime's names no instant (`parseDatetimeInput`).
 */
export function buildPropertyParams(
  blockId: string,
  key: string,
  value: string,
  valueType: string,
): BuildResult {
  if (valueType === 'number') {
    const num = readNumber(value)
    if (num !== null) return { ok: true, params: { blockId, key, valueNum: num } }
    if (value.trim()) {
      return { ok: false, error: 'invalidNumber' }
    }
    // Empty number field — clear the value using the correct typed field
    return { ok: true, params: { blockId, key, valueNum: null } }
  }
  if (valueType === 'date') {
    return { ok: true, params: { blockId, key, valueDate: value || null } }
  }
  if (valueType === 'datetime') {
    if (value === '') return { ok: true, params: { blockId, key, valueDate: null } }
    const canonical = parseDatetimeInput(value)
    if (canonical === null) return { ok: false, error: 'invalidDatetime' }
    return { ok: true, params: { blockId, key, valueDate: canonical } }
  }
  if (valueType === 'boolean') {
    // Boolean values are passed in as 'true'/'false' (or '' to clear).
    if (value === '') {
      return { ok: true, params: { blockId, key, valueBool: null } }
    }
    return { ok: true, params: { blockId, key, valueBool: value === 'true' } }
  }
  // Text and other types
  return { ok: true, params: { blockId, key, valueText: value } }
}

/**
 * The rows to show once `stored` is read: it, and the rows of `shown` still waiting for a first
 * value. The backend holds none without one, so it cannot answer for those.
 */
export function withUnfilledRows(stored: PropertyRow[], shown: PropertyRow[]): PropertyRow[] {
  const unfilled = shown.filter(
    ({ key, ...values }) =>
      Object.values(values).every((value) => value === null) && !stored.some((p) => p.key === key),
  )
  return [...stored, ...unfilled]
}

/**
 * Save a property value: validates type, calls setProperty, then
 * refreshes the property list via `onRefresh` when the caller has one.
 *
 * Returns `false` when validation fails (e.g. invalid number) so the
 * caller can show an appropriate error toast. `onWritten` hears the ops the
 * write appended, for a caller that offers to undo it.
 */
export async function handleSaveProperty(
  blockId: string,
  key: string,
  value: string,
  valueType: string,
  onRefresh: ((props: PropertyRow[]) => void) | undefined,
  onWritten?: (refs: OpRef[]) => void,
): Promise<boolean> {
  const result = buildPropertyParams(blockId, key, value, valueType)
  if (!result.ok) return false
  const written = unwrap(
    await commands.setProperty(result.params.blockId, result.params.key, {
      value_text: result.params.valueText ?? null,
      value_num: result.params.valueNum ?? null,
      value_date: result.params.valueDate ?? null,
      value_ref: result.params.valueRef ?? null,
      value_bool: result.params.valueBool ?? null,
    }),
  )
  onWritten?.(written.op_refs)
  if (onRefresh) onRefresh(unwrap(await commands.getProperties(blockId)))
  return true
}

/**
 * Write `items` as `key`'s list value on `blockId`, or delete the
 * property when no item is left: an empty list is no value. Resolves the ops
 * the write appended.
 */
export async function savePropertyList(
  blockId: string,
  key: string,
  items: PropertyList,
): Promise<OpRef[]> {
  if (items.length === 0) return unwrap(await commands.deleteProperty(blockId, key)).op_refs
  const written = unwrap(
    await commands.setProperty(blockId, key, {
      value_text: null,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
      value_list: items,
    }),
  )
  return written.op_refs
}

/**
 * Delete a property from a block and invoke the refresh callback.
 */
export async function handleDeleteProperty(
  blockId: string,
  key: string,
  onRefresh: () => void,
  onWritten?: (refs: OpRef[]) => void,
): Promise<void> {
  const written = unwrap(await commands.deleteProperty(blockId, key))
  onWritten?.(written.op_refs)
  onRefresh()
}

/** Every property definition of `spaceId`, page by page. */
export async function listAllPropertyDefs(spaceId: string): Promise<PropertyDefinition[]> {
  const defs: PropertyDefinition[] = []
  let cursor: string | null = null
  do {
    const page: PageResponse<PropertyDefinition> = unwrap(
      await commands.listPropertyDefs(spaceId, cursor, null),
    )
    defs.push(...page.items)
    cursor = page.has_more ? page.next_cursor : null
  } while (cursor !== null)
  return defs
}
