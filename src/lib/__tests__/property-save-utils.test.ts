/**
 * Tests for src/lib/property-save-utils.ts
 *
 * Validates:
 *  - buildPropertyParams: correct params for text, number, date types
 *  - buildPropertyParams: invalid number detection
 *  - buildPropertyParams: empty number field handling
 *  - handleSaveProperty: success and validation-failure paths
 *  - handleDeleteProperty: calls deleteProperty and onRefresh
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockedInvoke = vi.mocked(invoke)

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import type { PropertyRow } from '@/lib/bindings'
import type { PropertyDefinition } from '@/lib/bindings'
import { getTodayString } from '@/lib/date-utils'
import {
  buildInitParams,
  buildPropertyParams,
  carriedRenameDefinition,
  handleDeleteProperty,
  handleSaveProperty,
  NON_DELETABLE_PROPERTIES,
  opensDraftRow,
  readNumber,
  renameMayDeclareKey,
  savePropertyList,
  withUnfilledRows,
} from '@/lib/property-save-utils'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('readNumber', () => {
  it.each([
    ['1,5', 1.5],
    [' 1.5 ', 1.5],
    ['-3', -3],
    ['0', 0],
  ])('reads %j as %d', (text, expected) => {
    expect(readNumber(text)).toBe(expected)
  })

  it.each(['', '  ', '4e', '1,234.5', '1,2,3', 'Infinity'])('reads no number in %j', (text) => {
    expect(readNumber(text)).toBeNull()
  })
})

describe('buildPropertyParams', () => {
  it('returns valueText for text type', () => {
    const result = buildPropertyParams('B1', 'author', 'Alice', 'text')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'author', valueText: 'Alice' },
    })
  })

  it('returns empty string valueText for empty text', () => {
    const result = buildPropertyParams('B1', 'author', '', 'text')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'author', valueText: '' },
    })
  })

  it('returns valueNum for valid number', () => {
    const result = buildPropertyParams('B1', 'priority', '42', 'number')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'priority', valueNum: 42 },
    })
  })

  it('returns valueNum for decimal number', () => {
    const result = buildPropertyParams('B1', 'score', '3.14', 'number')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'score', valueNum: 3.14 },
    })
  })

  it('returns invalidNumber error for non-numeric input', () => {
    const result = buildPropertyParams('B1', 'priority', 'abc', 'number')
    expect(result).toEqual({ ok: false, error: 'invalidNumber' })
  })

  it('clears number field when value is empty', () => {
    const result = buildPropertyParams('B1', 'priority', '', 'number')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'priority', valueNum: null },
    })
  })

  it('clears number field when value is whitespace only', () => {
    const result = buildPropertyParams('B1', 'priority', '   ', 'number')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'priority', valueNum: null },
    })
  })

  it('returns valueDate for date type', () => {
    const result = buildPropertyParams('B1', 'due', '2026-06-15', 'date')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'due', valueDate: '2026-06-15' },
    })
  })

  it('returns null valueDate for empty date', () => {
    const result = buildPropertyParams('B1', 'due', '', 'date')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'due', valueDate: null },
    })
  })

  it('returns the canonical UTC valueDate for a datetime, typed or canonical (#6758)', () => {
    expect(buildPropertyParams('B1', 'start', '2026-11-14T08:30Z', 'datetime')).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'start', valueDate: '2026-11-14T08:30Z' },
    })
    expect(buildPropertyParams('B1', 'start', '2026-11-14 09:30+01:00', 'datetime')).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'start', valueDate: '2026-11-14T08:30Z' },
    })
  })

  it('refuses a datetime that names no instant, a day alone included (#6758)', () => {
    expect(buildPropertyParams('B1', 'start', '2026-11-14', 'datetime')).toEqual({
      ok: false,
      error: 'invalidDatetime',
    })
    expect(buildPropertyParams('B1', 'start', 'soon', 'datetime')).toEqual({
      ok: false,
      error: 'invalidDatetime',
    })
  })

  it('treats unknown types as text', () => {
    const result = buildPropertyParams('B1', 'custom', 'val', 'ref')
    expect(result).toEqual({
      ok: true,
      params: { blockId: 'B1', key: 'custom', valueText: 'val' },
    })
  })
})

describe('NON_DELETABLE_PROPERTIES', () => {
  it('contains all expected builtin keys', () => {
    for (const key of [
      'todo_state',
      'priority',
      'due_date',
      'scheduled_date',
      'created_at',
      'completed_at',
      'repeat',
      'repeat-until',
      'repeat-count',
      'repeat-seq',
      'repeat-origin',
    ]) {
      expect(NON_DELETABLE_PROPERTIES.has(key)).toBe(true)
    }
  })

  it('does not include user-deletable properties', () => {
    for (const key of ['effort', 'assignee', 'location']) {
      expect(NON_DELETABLE_PROPERTIES.has(key)).toBe(false)
    }
  })
})

describe('buildInitParams', () => {
  const makeDef = (key: string, valueType: string): PropertyDefinition => ({
    key,
    value_type: valueType,
    options: null,
    created_at: '2026-01-01T00:00:00Z',
    builtin: false,
  })

  // The draft-row types have no valid initializer: an arm returning
  // `valueText: ''` here is the empty init the backend refuses, which is how
  // a `url` property was declarable but never addable; a `valueRef:
  // null` is a row with no value, refused the same way.
  it.each(['text', 'select', 'url', 'ref'])(
    'returns null for the draft-row type %s',
    (valueType) => {
      expect(buildInitParams('B1', makeDef('k', valueType))).toBeNull()
    },
  )

  it('returns valueNum 0 for number type', () => {
    const result = buildInitParams('B1', makeDef('weight', 'number'))
    expect(result).toEqual({ blockId: 'B1', key: 'weight', valueNum: 0 })
  })

  it('returns today (local calendar day) as valueDate for date type', () => {
    // Must be the local day, not the UTC day — otherwise users in
    // negative-offset timezones get tomorrow's date by default.
    const result = buildInitParams('B1', makeDef('due', 'date'))
    expect(result).toEqual({ blockId: 'B1', key: 'due', valueDate: getTodayString() })
  })

  it('returns the current minute in UTC as valueDate for a datetime (#6758)', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(Date.UTC(2026, 10, 14, 8, 30, 45)))
      expect(buildInitParams('B1', makeDef('start', 'datetime'))).toEqual({
        blockId: 'B1',
        key: 'start',
        valueDate: '2026-11-14T08:30Z',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns null for unknown types', () => {
    const result = buildInitParams('B1', makeDef('mystery', 'blob'))
    expect(result).toBeNull()
  })

  // A key that holds several values takes a list and nothing else, so
  // a scalar placeholder is a write the backend refuses.
  it.each(['number', 'date'])('returns null for a %s definition that holds a list', (valueType) => {
    expect(buildInitParams('B1', { ...makeDef('k', valueType), multiple: true })).toBeNull()
  })
})

describe('opensDraftRow', () => {
  it('opens a draft for a type with no empty value, and for any list definition', () => {
    expect(opensDraftRow({ value_type: 'text' })).toBe(true)
    expect(opensDraftRow({ value_type: 'number' })).toBe(false)
    expect(opensDraftRow({ value_type: 'number', multiple: true })).toBe(true)
    expect(opensDraftRow({ value_type: 'date', multiple: true })).toBe(true)
  })
})

describe('savePropertyList (#6741)', () => {
  it('writes the items as the value_list and nothing else', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ set_property: () => withOps(makeBlockRow({ id: 'B1' })) }),
    )

    await savePropertyList('B1', 'tags', ['a', 2])

    expect(mockedInvoke).toHaveBeenCalledExactlyOnceWith('set_property', {
      blockId: 'B1',
      key: 'tags',
      value: {
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
        value_list: ['a', 2],
      },
    })
  })

  it('deletes the property when no item is left', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        delete_property: () => withOps({ block_id: 'B1', key: 'tags' }),
        set_property: () => withOps(makeBlockRow({ id: 'B1' })),
      }),
    )

    await savePropertyList('B1', 'tags', [])

    expect(mockedInvoke).toHaveBeenCalledExactlyOnceWith('delete_property', {
      blockId: 'B1',
      key: 'tags',
    })
  })

  it('propagates a refused write', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ set_property: () => Promise.reject(new Error('refused')) }),
    )

    await expect(savePropertyList('B1', 'tags', ['a'])).rejects.toThrow('refused')
  })
})

describe('handleSaveProperty', () => {
  it('saves text property and refreshes', async () => {
    const refreshedProps = [
      {
        key: 'author',
        value_text: 'Bob',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    ]
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        set_property: () => withOps(makeBlockRow({ id: 'B1' })),
        get_properties: () => refreshedProps,
      }),
    )

    const onRefresh = vi.fn()
    const ok = await handleSaveProperty('B1', 'author', 'Bob', 'text', onRefresh)

    expect(ok).toBe(true)
    expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
      blockId: 'B1',
      key: 'author',
      value: {
        value_text: 'Bob',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    expect(mockedInvoke).toHaveBeenCalledWith('get_properties', { blockId: 'B1' })
    expect(onRefresh).toHaveBeenCalledWith(refreshedProps)
  })

  it('returns false for invalid number without calling setProperty', async () => {
    const onRefresh = vi.fn()
    const ok = await handleSaveProperty('B1', 'count', 'abc', 'number', onRefresh)

    expect(ok).toBe(false)
    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('saves number property correctly', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        set_property: () => withOps(makeBlockRow({ id: 'B1' })),
        get_properties: () => [],
      }),
    )

    const onRefresh = vi.fn()
    const ok = await handleSaveProperty('B1', 'count', '99', 'number', onRefresh)

    expect(ok).toBe(true)
    expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
      blockId: 'B1',
      key: 'count',
      value: {
        value_text: null,
        value_num: 99,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
  })

  it('saves date property correctly', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        set_property: () => withOps(makeBlockRow({ id: 'B1' })),
        get_properties: () => [],
      }),
    )

    const onRefresh = vi.fn()
    const ok = await handleSaveProperty('B1', 'due', '2026-06-15', 'date', onRefresh)

    expect(ok).toBe(true)
    expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
      blockId: 'B1',
      key: 'due',
      value: {
        value_text: null,
        value_num: null,
        value_date: '2026-06-15',
        value_ref: null,
        value_bool: null,
      },
    })
  })

  it('propagates errors from setProperty', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ set_property: () => Promise.reject(new Error('backend error')) }),
    )

    const onRefresh = vi.fn()
    await expect(handleSaveProperty('B1', 'key', 'val', 'text', onRefresh)).rejects.toThrow(
      'backend error',
    )
    expect(onRefresh).not.toHaveBeenCalled()
  })
})

describe('handleDeleteProperty', () => {
  it('calls deleteProperty and invokes onRefresh', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ delete_property: () => withOps({ block_id: 'B1', key: 'author' }) }),
    )
    const onRefresh = vi.fn()

    await handleDeleteProperty('B1', 'author', onRefresh)

    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'B1',
      key: 'author',
    })
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('propagates errors from deleteProperty', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ delete_property: () => Promise.reject(new Error('delete failed')) }),
    )
    const onRefresh = vi.fn()

    await expect(handleDeleteProperty('B1', 'key', onRefresh)).rejects.toThrow('delete failed')
    expect(onRefresh).not.toHaveBeenCalled()
  })
})

// A renamed key had no `property_definitions` row of its own, so the
// next inline chip edit resolved it to the `'text'` fallback and re-flattened
// the typed column the rename had just carried over. `carriedRenameDefinition`
// decides what the rename may copy: a declaration the user already made, never
// an invented one, and never one that contradicts the row being carried (that
// would make the engine reject the rename's own write).
describe('carriedRenameDefinition', () => {
  const row = (over: Partial<PropertyRow> = {}): PropertyRow => ({
    key: 'k',
    value_text: null,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
    ...over,
  })

  it('carries a declaration that agrees with the carried column', () => {
    expect(
      carriedRenameDefinition({ value_type: 'number', options: null }, row({ value_num: 5 })),
    ).toEqual({ valueType: 'number', options: null })
    expect(
      carriedRenameDefinition(
        { value_type: 'date', options: null },
        row({ value_date: '2026-09-15' }),
      ),
    ).toEqual({ valueType: 'date', options: null })
    expect(
      carriedRenameDefinition(
        { value_type: 'datetime', options: null },
        row({ value_date: '2026-09-15T08:30Z' }),
      ),
    ).toEqual({ valueType: 'datetime', options: null })
    expect(
      carriedRenameDefinition({ value_type: 'boolean', options: null }, row({ value_bool: 0 })),
    ).toEqual({ valueType: 'boolean', options: null })
    expect(
      carriedRenameDefinition({ value_type: 'ref', options: null }, row({ value_ref: 'B2' })),
    ).toEqual({ valueType: 'ref', options: null })
    expect(
      carriedRenameDefinition({ value_type: 'text', options: null }, row({ value_text: 'hi' })),
    ).toEqual({ valueType: 'text', options: null })
  })

  // `url` is text-only: unlike `text`/`select` the engine's matrix has
  // no ref arm for it, so a url declaration over a bare `value_ref` row would
  // make the engine reject the rename's own write.
  it('carries a url declaration over text, never over a bare ref', () => {
    expect(
      carriedRenameDefinition(
        { value_type: 'url', options: null },
        row({ value_text: 'https://example.com' }),
      ),
    ).toEqual({ valueType: 'url', options: null })
    expect(
      carriedRenameDefinition({ value_type: 'url', options: null }, row({ value_ref: 'B2' })),
    ).toBeNull()
  })

  it('carries select options, which the definition is not creatable without', () => {
    expect(
      carriedRenameDefinition(
        { value_type: 'select', options: '["a","b"]' },
        row({ value_text: 'a' }),
      ),
    ).toEqual({ valueType: 'select', options: '["a","b"]' })
    // `create_property_def_inner` rejects a select with no options array.
    expect(
      carriedRenameDefinition({ value_type: 'select', options: null }, row({ value_text: 'a' })),
    ).toBeNull()
  })

  it('mirrors the engine in letting a text/select declaration hold a ref', () => {
    expect(
      carriedRenameDefinition({ value_type: 'text', options: null }, row({ value_ref: 'B2' })),
    ).toEqual({ valueType: 'text', options: null })
  })

  it('invents nothing for a key that was never declared', () => {
    expect(carriedRenameDefinition(null, row({ value_num: 5 }))).toBeNull()
    expect(carriedRenameDefinition(undefined, row({ value_text: 'hi' }))).toBeNull()
  })

  it('skips a declaration that contradicts the carried column', () => {
    // `number` over a `value_text` row: copying it makes the engine reject
    // the rename's own write ("Property 'x' expects type 'number', got 'text'").
    expect(
      carriedRenameDefinition({ value_type: 'number', options: null }, row({ value_text: 'five' })),
    ).toBeNull()
    expect(
      carriedRenameDefinition({ value_type: 'date', options: null }, row({ value_num: 5 })),
    ).toBeNull()
    expect(
      carriedRenameDefinition({ value_type: 'ref', options: null }, row({ value_text: 'hi' })),
    ).toBeNull()
  })

  it('skips a value_type create_property_def would reject outright', () => {
    expect(
      carriedRenameDefinition({ value_type: 'timestamp', options: null }, row({ value_text: 'x' })),
    ).toBeNull()
  })

  // Adversarial review — step 4 is not the only declaration check the engine
  // runs. `validate_property_value` step 5 also requires a `select`'s
  // `value_text` to be IN its options array, and errors outright on options
  // JSON it cannot parse. A declaration failing either of those rejects the
  // rename's own write exactly like a type mismatch does, so it must not be
  // copied. The drift is reachable: the Properties tab edits an options list
  // in place, long after values were stored against it.
  it('skips a select declaration whose options no longer contain the carried value', () => {
    expect(
      carriedRenameDefinition(
        { value_type: 'select', options: '["a","b"]' },
        row({ value_text: 'c' }),
      ),
    ).toBeNull()
  })

  it('skips a select declaration with unusable options JSON', () => {
    // Malformed: engine step 5 fails with "has malformed options JSON".
    expect(
      carriedRenameDefinition({ value_type: 'select', options: '{oops' }, row({ value_text: 'a' })),
    ).toBeNull()
    // Not a JSON array of strings: `serde_json::from_str::<Vec<String>>` fails.
    expect(
      carriedRenameDefinition({ value_type: 'select', options: '[1,2]' }, row({ value_text: 'a' })),
    ).toBeNull()
    // Empty array: `create_property_def_inner` rejects it up front.
    expect(
      carriedRenameDefinition({ value_type: 'select', options: '[]' }, row({ value_text: 'a' })),
    ).toBeNull()
  })

  // A list is taken only by a key whose definition holds several
  // values, so the flag goes with it, and a scalar never carries it.
  it('carries a list definition with its flag, and only over a list', () => {
    expect(
      carriedRenameDefinition(
        { value_type: 'number', options: null, multiple: true },
        row({ value_list: [1, 2] }),
      ),
    ).toEqual({ valueType: 'number', options: null, multiple: true })
    expect(
      carriedRenameDefinition(
        { value_type: 'select', options: '["a","b"]', multiple: true },
        row({ value_list: ['a', 'b'] }),
      ),
    ).toEqual({ valueType: 'select', options: '["a","b"]', multiple: true })
    expect(
      carriedRenameDefinition(
        { value_type: 'text', options: null, multiple: true },
        row({ value_text: 'one' }),
      ),
    ).toBeNull()
    expect(
      carriedRenameDefinition({ value_type: 'text', options: null }, row({ value_list: ['a'] })),
    ).toBeNull()
  })

  it('skips a select list holding an item the options no longer list', () => {
    expect(
      carriedRenameDefinition(
        { value_type: 'select', options: '["a"]', multiple: true },
        row({ value_list: ['a', 'c'] }),
      ),
    ).toBeNull()
  })

  it('still carries a select whose ref-valued row escapes the options check', () => {
    // Engine step 5 only constrains `value_text`; a select-declared key
    // holding a ref passes it, so the copy stays safe.
    expect(
      carriedRenameDefinition({ value_type: 'select', options: '["a"]' }, row({ value_ref: 'B2' })),
    ).toEqual({ valueType: 'select', options: '["a"]' })
  })
})

// #4041 review notes 3 + 4 — the rename must only DECLARE a key whose
// declaration it could withdraw again, because the value write that follows can
// still fail and `delete_property_def_inner` refuses to remove a definition for
// a builtin key or for one any `block_properties` row references.
describe('renameMayDeclareKey', () => {
  /** Backend stand-in: `get_property_def`, and the keys blocks hold per space (`query_by_property`). */
  function installBackend(
    defs: Record<string, PropertyDefinition>,
    keysInUse: string[],
    keysInOtherSpace: string[] = [],
  ) {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        get_property_def: (args) => defs[String(args['key'])] ?? null,
        query_by_property: (args) => {
          const request = args['request'] as { key: string }
          const scope = args['scope'] as { space_id: string }
          const held = (scope.space_id === 'SPACE_A' ? keysInUse : keysInOtherSpace).includes(
            request.key,
          )
          return {
            items: held ? [makeBlockRow({ id: 'HOLDER' })] : [],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        },
      }),
    )
  }

  it('allows a fresh, unused, non-builtin key', async () => {
    installBackend({}, ['estimate'])
    expect(await renameMayDeclareKey('SPACE_A', 'effortPoints')).toBe(true)
  })

  it('refuses a key any block already holds a value for', async () => {
    // The un-exitable state: the definition could never be deleted again while
    // those rows exist, so it must not be written in the first place.
    installBackend({}, ['estimate', 'status'])
    expect(await renameMayDeclareKey('SPACE_A', 'status')).toBe(false)
  })

  it('allows a key only another space uses: definitions are per space (#5841)', async () => {
    installBackend({}, [], ['effortPoints'])
    expect(await renameMayDeclareKey('SPACE_A', 'effortPoints')).toBe(true)
  })

  it('refuses an already-declared key — that row is not this rename to withdraw', async () => {
    installBackend(
      {
        effortPoints: {
          key: 'effortPoints',
          value_type: 'text',
          options: null,
          created_at: 'T',
          builtin: false,
        },
      },
      [],
    )
    expect(await renameMayDeclareKey('SPACE_A', 'effortPoints')).toBe(false)
    // Declared in the space the rename happens in.
    expect(mockedInvoke).toHaveBeenCalledWith('get_property_def', {
      spaceId: 'SPACE_A',
      key: 'effortPoints',
    })
  })

  it('refuses builtin and column-backed keys without any lookup', async () => {
    installBackend({}, [])
    // `delete_property_def_inner` refuses every `is_builtin_property_key`, so
    // such a declaration is permanent the moment it lands.
    for (const key of ['repeat', 'created_at', 'completed_at', 'due_date', 'space']) {
      expect(await renameMayDeclareKey('SPACE_A', key)).toBe(false)
    }
    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})

describe('withUnfilledRows', () => {
  const row = (key: string, value_text: string | null = null): PropertyRow => ({
    key,
    value_text,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  })

  it('keeps the rows still waiting for a value, after what was read', () => {
    const stored = [row('author', 'Ann'), row('status', 'open')]
    const shown = [row('author'), row('gone', 'text'), row('rating'), row('status')]
    expect(withUnfilledRows(stored, shown)).toEqual([...stored, row('rating')])
  })

  it('shows nothing when nothing is stored or waiting', () => {
    expect(withUnfilledRows([], [row('gone', 'text')])).toEqual([])
  })
})
